interface ChatMessageToolCall {
  toolName: string
  args?: unknown
  timestamp?: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  followUps?: string[]
  toolCalls?: ChatMessageToolCall[]
}

export interface AiChat {
  id: string
  projectId: string
  userId: string | null
  name: string | null
  messages: ChatMessage[]
  pinned: boolean
  tags: string[]
  parentChatId: string | null
  parentChat?: { id: string; name: string | null } | null
  created: string
  updated: string
}
