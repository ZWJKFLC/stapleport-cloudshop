import { api } from './api.js'
import { Problem, wallet } from './values.js'

const lifetime = 5 * 60 * 1000
const statement =
  'Claim administrator access to this new CloudShop store. No transaction or spending approval.'

const walletErrors = new Map([
  [4001, 'wallet_cancelled'],
  [4100, 'wallet_unauthorized'],
  [4200, 'wallet_unsupported'],
  [4900, 'wallet_disconnected'],
  [4901, 'wallet_network'],
  [-32002, 'wallet_pending'],
])

async function request(provider, method, params = [], timeout = 20000) {
  let timer
  const timedOut = method === 'personal_sign' ? 'wallet_expired' : 'wallet_timeout'
  try {
    return await Promise.race([
      provider.request({ method, params }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Problem(timedOut)), timeout)
      }),
    ])
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem(walletErrors.get(Number(error?.code)) ?? 'wallet_failed')
  } finally {
    clearTimeout(timer)
  }
}

function account(accounts) {
  if (!Array.isArray(accounts) || !accounts.length) throw new Problem('wallet_unauthorized')
  return wallet(accounts[0])
}

function remaining(expires) {
  if (!Number.isSafeInteger(expires)) throw new Problem('wallet_message')
  const ms = expires - Date.now()
  if (ms > lifetime) throw new Problem('wallet_message')
  if (ms <= 0) throw new Problem('wallet_expired')
  return ms
}

function signingText({ message, expires }, address, origin) {
  remaining(expires)
  if (typeof message !== 'string') throw new Problem('wallet_message')
  const lines = message.split('\n')
  if (
    lines.length !== 11 ||
    lines[0] !== new URL(origin).host + ' wants you to sign in with your Ethereum account:' ||
    wallet(lines[1]).toLowerCase() !== address.toLowerCase() ||
    lines[2] !== '' ||
    lines[3] !== statement ||
    lines[4] !== '' ||
    lines[5] !== 'URI: ' + origin + '/admin' ||
    lines[6] !== 'Version: 1' ||
    lines[7] !== 'Chain ID: 56' ||
    !/^Nonce: [0-9a-f]{64}$/.test(lines[8]) ||
    lines[9] !== 'Issued At: ' + new Date(expires - lifetime).toISOString() ||
    lines[10] !== 'Expiration Time: ' + new Date(expires).toISOString()
  )
    throw new Problem('wallet_message')
  return (
    '0x' +
    Array.from(new TextEncoder().encode(message), (byte) => byte.toString(16).padStart(2, '0')).join('')
  )
}

export async function claimWithWallet(current, progress) {
  const { origin } = location
  const adminPage = () => location.origin === origin && /^\/admin\/?$/.test(location.pathname)
  if (!current() || location.protocol !== 'https:' || !adminPage()) throw new Problem('wallet_origin')
  const provider = window.ethereum
  if (typeof provider?.request !== 'function') throw new Problem('wallet_missing')
  let changed = false
  function check() {
    if (!current() || !adminPage()) throw new Problem('wallet_origin')
    if (changed || window.ethereum !== provider) throw new Problem('wallet_changed')
  }
  async function verify() {
    check()
    const selected = account(await request(provider, 'eth_accounts'))
    check()
    if (selected.toLowerCase() !== address.toLowerCase()) throw new Problem('wallet_changed')
    if ((await request(provider, 'eth_chainId')) !== '0x38') throw new Problem('wallet_network')
  }

  progress('请在钱包中连接本店的收款地址。')
  const address = account(await request(provider, 'eth_requestAccounts', [], 120000))
  check()
  const listeners = [
    [
      'accountsChanged',
      (accounts) => {
        const selected = Array.isArray(accounts) && accounts[0]
        if (typeof selected !== 'string' || selected.toLowerCase() !== address.toLowerCase()) changed = true
      },
    ],
    [
      'chainChanged',
      (chain) => {
        if (chain !== '0x38') changed = true
      },
    ],
    ['disconnect', () => (changed = true)],
  ]
  const watch = typeof provider.on === 'function' && typeof provider.removeListener === 'function'
  let signature
  try {
    if (watch) for (const [event, listener] of listeners) provider.on(event, listener)
    if ((await request(provider, 'eth_chainId')) !== '0x38') throw new Problem('wallet_network')
    check()
    progress('正在核对本店的认领请求。')
    const challenge = await api('/wallet/challenge', { address }).catch((error) => {
      if (error.code === 'uncertain') throw new Problem('wallet_challenge')
      throw error
    })
    const text = signingText(challenge, address, origin)
    await verify()
    check()
    progress('请在钱包中核对域名和认领用途，再签名。')
    signature = await request(provider, 'personal_sign', [text, address], remaining(challenge.expires))
    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature))
      throw new Problem('wallet_signature')
    await verify()
    remaining(challenge.expires)
  } finally {
    if (watch) for (const [event, listener] of listeners) provider.removeListener(event, listener)
  }
  check()
  progress('正在领取管理钥匙。')
  return api('/wallet/claim', { address, signature })
}
