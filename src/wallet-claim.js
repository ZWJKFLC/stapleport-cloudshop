import { createSiweMessage } from 'viem/siwe'
import { getAddress, verifyMessage } from 'viem/utils'
import { id, json, nowOf, requireThat, same, tag } from './basic.js'
import { ready } from './auth.js'
import { checkedAddress } from './catalog.js'
import { activate, claimState } from './quick.js'

const cookieName = '__Host-shop-wallet'
const lifetime = 300
const cookie = (token) =>
  `${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${token ? lifetime : 0}`

function session(request, now) {
  const pieces = (request.headers.get('cookie') || '').split(';').map((v) => v.trim())
  const match = pieces.filter((v) => v.startsWith(cookieName + '='))
  const value = match.length === 1 && match[0].slice(cookieName.length + 1)
  requireThat(/^\d{13}\.[a-f0-9]{32}$/.test(value), 403, 'wallet_expired')
  const start = Number(value.split('.')[0])
  requireThat(start <= now && now < start + lifetime * 1000, 403, 'wallet_expired')
  return value
}

export async function walletClaim(ctx, request, finish, data) {
  const url = new URL(ctx.origin)
  requireThat(ctx.quick && !ctx.demo && url.protocol === 'https:', 409, 'activation_unavailable')
  requireThat(request.headers.get('origin') === ctx.origin, 403, 'forbidden')
  await ready(ctx)
  const state = await claimState(ctx)
  requireThat(state.wallet, 409, 'activation_unavailable')
  const address = checkedAddress(data.address)
  const now = nowOf(ctx)
  const token = finish ? session(request, now) : now + '.' + id()
  const start = Number(token.split('.')[0])
  const expires = start + lifetime * 1000
  const nonce = await tag(ctx, 'wallet:nonce', [state.code, ctx.origin, token, address].join('|'))
  const message = createSiweMessage({
    domain: url.host,
    address: getAddress(address),
    statement: 'Claim administrator access to this new CloudShop store. No transaction or spending approval.',
    uri: ctx.origin + '/admin',
    version: '1',
    chainId: 56,
    nonce,
    issuedAt: new Date(start),
    expirationTime: new Date(expires),
  })
  if (!finish) return json({ ok: true, message, expires }, 200, { 'set-cookie': cookie(token) })

  const signature = data.signature
  requireThat(typeof signature === 'string' && /^0x[0-9a-fA-F]{130}$/.test(signature), 403, 'wallet_mismatch')
  const valid = await verifyMessage({ address, message, signature }).catch(() => false)
  requireThat(valid && same(state.treasury, address), 403, 'wallet_mismatch')
  requireThat(nowOf(ctx) < expires, 403, 'wallet_expired')
  const result = await activate(ctx, { code: state.code }, address)
  return json(result, 200, { 'set-cookie': cookie('') })
}
