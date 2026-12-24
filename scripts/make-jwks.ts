/** Prints a new OAUTH_JWKS value. It is a private key: paste it straight into the host's secret settings. */
import { generateKeyPairSync } from 'node:crypto'
import { newId } from '#core/util.ts'
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
console.log(JSON.stringify({ keys: [{ ...privateKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: newId('key') }] }))
