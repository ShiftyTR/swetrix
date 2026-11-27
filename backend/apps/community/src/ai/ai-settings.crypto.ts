import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'
import { deriveKey } from '../common/utils'

const encryptionKey = () => {
  if (!process.env.SECRET_KEY_BASE) {
    throw new Error('SECRET_KEY_BASE is required to store secrets')
  }
  return Buffer.from(deriveKey('instance-settings', 32), 'hex')
}

export const encryptSetting = (value: string, name: string) => {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  cipher.setAAD(Buffer.from(name))
  const encrypted = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final(),
  ])
  return [iv, cipher.getAuthTag(), encrypted]
    .map((part) => part.toString('base64'))
    .join('.')
}

export const decryptSetting = (value: string, name: string) => {
  const [iv, tag, encrypted] = value
    .split('.')
    .map((part) => Buffer.from(part, 'base64'))
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv)
  decipher.setAAD(Buffer.from(name))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
    'utf8',
  )
}
