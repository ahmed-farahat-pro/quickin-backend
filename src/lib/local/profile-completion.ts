// Reads and validates a "Complete your profile" request (profile-completion-core).
// Only the fields the account is MISSING are read — anything already on file is
// ignored if sent, so this screen can never overwrite a saved name, phone, ID or
// payout destination. Answers with the same per-field `fields` map the signup and
// host application use, keyed like the request body.
import { normalizePhone } from './phone-core'
import { isIdDocumentImage, normalizeDocType, type DocType } from './host-verification-core'
import { normalizeDocumentNumber } from './id-change-core'
import { checkName, nameProblemMessage, normalizeName } from './name-policy'
import { isPayoutMethodError, validatePayout, type PayoutMethodRecord } from './payout-method-core'
import { PHONE_TAKEN_MESSAGE } from './signup-identity-core'
import { fieldsToCollect, type ProfileCompletion } from './profile-completion-core'
import { phoneTakenByOther } from './auth'

export interface ProfileCompletionParts {
  fullName?: string
  phone?: string
  document?: { docType: DocType; idNumber: string; idFront: string; idBack: string }
  payout?: PayoutMethodRecord
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

export async function readProfileCompletion(
  b: Record<string, unknown>,
  state: ProfileCompletion,
  email: string
): Promise<{ parts: ProfileCompletionParts; fields?: undefined } | { parts?: undefined; fields: Record<string, string> }> {
  const fields: Record<string, string> = {}
  const parts: ProfileCompletionParts = {}

  for (const field of fieldsToCollect(state)) {
    if (field === 'full_name') {
      const name = normalizeName(b.full_name ?? b.fullName)
      const problem = checkName(name)
      if (problem) fields.full_name = nameProblemMessage(problem)
      else parts.fullName = name
    } else if (field === 'phone') {
      const raw = str(b.phone)
      const phone = normalizePhone(raw)
      if (!raw) fields.phone = 'Phone number is required'
      else if (!phone) fields.phone = 'Enter a valid phone number, like 010 1234 5678'
      else if (await phoneTakenByOther(phone, email)) fields.phone = PHONE_TAKEN_MESSAGE
      else parts.phone = phone
    } else if (field === 'id_document') {
      let docType: DocType | null = null
      try {
        docType = normalizeDocType(b.doc_type ?? b.docType)
      } catch (e) {
        fields.doc_type = e instanceof Error ? e.message : 'Please choose which document you are uploading'
      }
      let idNumber = ''
      try {
        idNumber = normalizeDocumentNumber(b.id_number ?? b.idNumber, docType ?? undefined)
      } catch (e) {
        fields.id_number = e instanceof Error ? e.message : 'Please enter the number on your document'
      }
      const idFront = str(b.id_front ?? b.idFront)
      const idBack = str(b.id_back ?? b.idBack)
      if (!isIdDocumentImage(idFront)) fields.id_front = 'A photo of the front of your ID is required'
      if (!isIdDocumentImage(idBack)) fields.id_back = 'A photo of the back of your ID is required'
      if (docType && !fields.id_number && !fields.id_front && !fields.id_back) {
        parts.document = { docType, idNumber, idFront, idBack }
      }
    } else if (field === 'payout') {
      try {
        const raw = b.payout && typeof b.payout === 'object' ? (b.payout as Record<string, unknown>) : {}
        parts.payout = validatePayout(raw as Parameters<typeof validatePayout>[0])
      } catch (e) {
        if (!isPayoutMethodError(e)) throw e
        fields.payout = (e as Error).message
      }
    }
  }

  if (Object.keys(fields).length) return { fields }
  return { parts }
}
