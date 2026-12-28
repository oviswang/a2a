import { confirmation, confirmationExample, type OpDoc } from './types.ts'

export const prepareSchemas: Record<string, OpDoc> = {
  prepare_step: {
    output: confirmation,
    example: { input: { step: 'invite_member', emails: ['zhou@demo.invalid'] }, data: { ...confirmationExample, preview: { step: 'invite_member' } } },
  },
}
