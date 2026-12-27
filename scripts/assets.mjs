import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
mkdirSync(join(root, 'public/assets'), { recursive: true })
copyFileSync(join(root, 'node_modules/qrcode-generator/dist/qrcode.mjs'), join(root, 'public/assets/qr.mjs'))
