import type { MatchType } from './matching'

export type QueueKind =
  | 'public_reply' | 'private_reply' | 'dm' | 'link' | 'reminder'
  | 'ai_reply' | 'qualifier_question' | 'qualifier_final' | 'manual'

export type SendPayload =
  | { type: 'text'; text: string }
  | { type: 'public_reply'; text: string }
  | { type: 'button'; text: string; buttonLabel: string; buttonUrl: string }
  | { type: 'quick_replies'; text: string; replies: Array<{ title: string; payload: string }> }

export interface AutomationForRouting {
  id: string
  keywords: string[]
  matchType: MatchType
  mediaId: string | null
  triggerComment: boolean
  triggerStory: boolean
  triggerDm: boolean
  publicReplyEnabled: boolean
  publicReplyVariations: string[]
  welcomeDm: string | null
  quickReplyLabel: string | null
  linkText: string | null
  linkButtonLabel: string | null
  linkUrl: string | null
  reminderEnabled: boolean
  reminderText: string | null
  reminderDelayMinutes: number
}

export interface ContactState {
  igUserId: string
  lastAutomationId: string | null
  optedOut: boolean
  automationPaused: boolean
}

export interface QueueDraft {
  kind: QueueKind
  automationId: string
  contactIgId: string | null
  commentId: string | null
  mediaId: string | null
  commentCreatedAt: string | null
  payload: SendPayload
  delayMinutes: number
  requiresOpenWindow: boolean
}

export type RouteResult =
  | { action: 'ignore'; reason: string }
  | { action: 'enqueue'; automationId: string; drafts: QueueDraft[] }
