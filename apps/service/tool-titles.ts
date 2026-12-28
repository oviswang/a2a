/** The names of tools as people read them in their client's list and in its questions, in both languages. `op.title` itself stays the key of the pages. */
import type { Op } from '#core/types.ts'
import { TITLES } from './words.ts'

/**
 * Operations that only read. Those that change something, or are sensitive, have their English title in words.ts for the pages.
 * Some clients find tools by comparing words, titles included, so a title repeats a word of the name where it can.
 */
const READS: Record<string, string> = {
  whoami: 'See who I am here', list_orgs: 'List my organizations', list_invites: 'See my invitations', list_members: 'List the members', context_status: 'See whether the organization choice is approved', list_connections: 'List my connected clients',
  search_assets: 'Search the organization\'s methods', get_version: 'Read one version', request_download: 'Download a version', suggest_assets: 'Suggest methods for this task', check_workflow: 'Check whether the next step may start', discover_candidates: 'Look for duplicates with an approved summary',
  list_waiting: 'See what waits for me', weekly_summary: 'Summary of the week', list_submissions: 'List proposals', get_submission: 'Read a proposal', list_licenses: 'List licenses', get_capability: 'Open a capability', list_affected: 'List affected versions', list_due_reviews: 'See what is due for review', get_delivery: 'Read a delivery form', eval_summary: 'See evaluation results',
  list_issues: 'List known issues', list_questions: 'List questions members left', my_feedback_receipts: 'See what became of my reports and questions', my_platform_feedback: 'See my feedback to the A2A.FUN team', my_affected_uses: 'See versions I used that were stopped or corrected', correction_summary: 'See how suggested changes did', list_feedback: 'Read feedback on uses', list_connectors: 'List business connections', get_deliveries: 'See business deliveries',
  outcome_summary: 'See the cost of batches', get_my_contributions: 'See feedback on my contributions', pilot_summary: 'See trial results', learning_metrics: 'See learning metrics', get_org_usage: 'See how much the organization uses',
}
export const englishTitle = (op: Op): string | undefined => TITLES[op.title] ?? READS[op.name]
export const titleOf = (op: Op): string => { const en = englishTitle(op); return en ? `${en} / ${op.title}` : op.title }
