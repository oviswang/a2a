export interface Cost { source: string; batch: string; currency: string; minor_per_accepted: string | null }
export interface Summary {
  org: string; format: 2 | 3; snapshot_at: string | null; versions: number; capabilities: number; deliveries: number; feedback: number; excluded: number
  evidence_status: 'complete' | 'partial' | 'unavailable' | 'not_included'; withheld: number; costs: Cost[]; repeated_pieces: number; unrecognized: string[]
}
export interface Verified<S = Summary> { files: Map<string, Uint8Array>; manifest: any; summary: S }
export class VerifyError extends Error { constructor(code: string, message: string, at?: string); code: string }
export const MAX_ENTRIES: number
export const MAX_UNPACKED: number
export const KIND_FIELDS: Record<string, string[]>
export function costPerAccepted(totalMinor: number, accepted: number): string | null
export function verifyFiles(source: { names: string[]; read(name: string): Uint8Array }, org: string): Verified
export function verifyExport(bytes: Uint8Array, org: string, opts?: { receipt?: string | undefined }): Verified<Summary & { package_digest: string; receipt: 'matched' | 'not_checked' }>
export function readPackage(path: string): Uint8Array
