import { chainTag } from './sweep-markets.js'
import { HUB, pad, word } from './sweep-tx.js'
import { PolicyError, requirePolicy } from './policy-data.js'

const cancelled = '已取消钱包请求，未向店铺提交签名。'
const changed = '钱包或网络已变更，请重新连接收款钱包。'
const expired = '签名请求已失效，请重新准备授权。'
const invalid = '未能核对钱包网络上的验证合约、兑换路由或授权序号，请重新查询。'

async function request(provider, method, params, remaining) {
  const timeout = Math.min(remaining, ['eth_requestAccounts', 'eth_signTypedData_v4'].includes(method) ? 120000 : 20000)
  let timer
  try {
    return await Promise.race([
      provider.request({ method, params }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new PolicyError('钱包请求超时，请先关闭钱包中未完成的请求。')), timeout)
      }),
    ])
  } catch (error) {
    if (error instanceof PolicyError) throw error
    if (Number(error?.code) === 4001) throw new PolicyError(cancelled)
    if (Number(error?.code) === -32002) throw new PolicyError('钱包中有待处理的请求，请先核对或关闭。')
    if (method === 'eth_call') throw new PolicyError(invalid)
    throw new PolicyError('未能完成钱包请求，请检查连接和 EIP-712 签名支持。')
  } finally {
    clearTimeout(timer)
  }
}

export async function connectPolicyWallet(prepared, market, current, onChange) {
  const { policy } = prepared
  const { origin } = location
  requirePolicy(location.protocol === 'https:' && /^\/admin\/?$/.test(location.pathname),
    '请用 HTTPS 打开本店商家后台后再连接钱包。')
  const provider = window.ethereum
  requirePolicy(typeof provider?.request === 'function', '请在支持 EIP-712 签名的钱包浏览器中打开此页。')
  const expectedChain = chainTag(market)
  const sameChain = (value) => typeof value === 'string' && value.toLowerCase() === expectedChain
  const sameAccount = (list) => Array.isArray(list) && typeof list[0] === 'string' &&
    list[0].toLowerCase() === policy.treasury
  const watch = typeof provider.on === 'function' && typeof provider.removeListener === 'function'
  let closed = false
  function check() {
    requirePolicy(current() && prepared.expiresAt > Date.now() && location.origin === origin &&
      /^\/admin\/?$/.test(location.pathname), expired)
    requirePolicy(!closed && window.ethereum === provider, changed)
  }
  async function call(method, params = []) {
    check()
    const result = await request(provider, method, params, prepared.expiresAt - Date.now())
    check()
    return result
  }
  const listeners = [
    ['accountsChanged', (list) => { if (!sameAccount(list)) invalidate() }],
    ['chainChanged', (value) => { if (!sameChain(value)) invalidate() }],
    ['disconnect', invalidate],
  ]
  function close() {
    if (closed) return
    closed = true
    if (watch) for (const [name, fn] of listeners) provider.removeListener(name, fn)
  }
  function invalidate() {
    close()
    onChange(changed)
  }
  async function verify() {
    requirePolicy(sameChain(await call('eth_chainId')),
      '请在钱包中切换至 ' + market.network + ' 主网（链 ID ' + market.chainId + '）后重新连接。')
    requirePolicy(sameAccount(await call('eth_accounts')), changed)
    const data = '0x6f156092' + pad(policy.treasury) + pad(policy.token) + policy.shopId.slice(2)
    const state = await call('eth_call', [{ to: HUB, data }, 'latest'])
    requirePolicy(typeof state === 'string' && state.toLowerCase() ===
      '0x' + word(BigInt(policy.nonce)) + word(0).repeat(3) + pad(policy.router), invalid)
    requirePolicy(sameChain(await call('eth_chainId')) && sameAccount(await call('eth_accounts')), changed)
  }
  async function sign(event) {
    requirePolicy(event?.isTrusted === true, '请本人核对后点击签名按钮。')
    await verify()
    const signature = await call('eth_signTypedData_v4', [policy.treasury, prepared.data])
    requirePolicy(typeof signature === 'string' && /^0x(?:[\da-fA-F]{2}){1,2048}$/.test(signature) &&
      !/^0x0+$/.test(signature), '钱包返回的签名格式不正确。')
    await verify()
    check()
    return signature.toLowerCase()
  }
  try {
    requirePolicy(sameAccount(await call('eth_requestAccounts')), '当前账户与本店收款地址不符，请切换账户。')
    if (watch) for (const [name, fn] of listeners) provider.on(name, fn)
    await verify()
    return { close, sign }
  } catch (error) {
    close()
    throw error
  }
}
