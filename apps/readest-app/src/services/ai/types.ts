import type { LanguageModel, EmbeddingModel } from 'ai';

export type AIProviderName = 'ollama' | 'ai-gateway' | 'openrouter';

export interface AIProvider {
  id: AIProviderName;
  name: string;
  requiresAuth: boolean;

  getModel(): LanguageModel;
  getEmbeddingModel(): EmbeddingModel;

  isAvailable(): Promise<boolean>;
  healthCheck(): Promise<boolean>;
}

/**
 * LOCAL CUSTOMIZATION (not upstream): a named, complete provider setup that can
 * be recalled from the AI panel in one click. Only provider-specific fields are
 * captured — global switches (enabled, disableThinking, roleSystemPrompt,
 * spoilerProtection, reedy, …) stay outside so switching profiles never
 * silently changes how the rest of the app behaves.
 */
export interface AIProviderProfile {
  id: string;
  name: string;
  provider: AIProviderName;
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaEmbeddingModel: string;
  aiGatewayApiKey?: string;
  aiGatewayModel?: string;
  aiGatewayCustomModel?: string;
  openrouterApiKey?: string;
  openrouterBaseUrl?: string;
  openrouterModel?: string;
  openrouterEmbeddingModel?: string;
}

export interface AISettings {
  enabled: boolean;
  provider: AIProviderName;

  /** Saved provider setups. Absent means only the built-in default exists. */
  profiles?: AIProviderProfile[];
  /** Empty / absent means the built-in default profile is active. */
  activeProfileId?: string;

  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaEmbeddingModel: string;

  aiGatewayApiKey?: string;
  aiGatewayModel?: string;
  aiGatewayCustomModel?: string;
  aiGatewayEmbeddingModel?: string;

  // OpenAI-compatible provider (OpenRouter, Together, Groq, vLLM, ...).
  // Default base URL is OpenRouter's, but any compatible endpoint works.
  openrouterApiKey?: string;
  openrouterBaseUrl?: string;
  openrouterModel?: string;
  openrouterEmbeddingModel?: string;

  /**
   * LOCAL CUSTOMIZATION (not upstream): ask the model to skip its reasoning
   * pass. Set from the multi-role narration page; only the role-recognition
   * requests honour it today. Reasoning models (Qwen3, DeepSeek-R1, …) spend
   * tens of seconds thinking before answering a cast-extraction prompt, which
   * makes a chapter take minutes. When off we send no such field at all, so
   * endpoints that reject unknown parameters are unaffected.
   */
  disableThinking?: boolean;

  /**
   * LOCAL CUSTOMIZATION (not upstream): the speaker-attribution system prompt
   * used on every book (roles page → "System prompt"). The settings box is
   * prefilled with the built-in text and stores it as a whole, so this field
   * is a REPLACEMENT, not an addendum. Empty — or exactly the built-in text —
   * means "use the built-in rules", which is what keeps an upgrade from being
   * pinned to an old copy. Per-book hints go to the book's own `bookPrompt`.
   */
  roleSystemPrompt?: string;

  /**
   * LOCAL CUSTOMIZATION: the other four role-AI tasks each get their own
   * editable system prompt. Empty, or exactly the built-in text, means
   * "use built-in" — the same rule `roleSystemPrompt` follows.
   */
  createSystemPrompt?: string;
  genderSystemPrompt?: string;
  voiceSystemPrompt?: string;
  cleanupSystemPrompt?: string;
  /**
   * Named user hints for speaker recognition (name + prompt content). The
   * selected scheme is appended after the system prompt; the per-book clue
   * stays separate because it belongs to the book, not to the scheme.
   */
  hintProfiles?: { name: string; hint: string; savedAt: number }[];
  hintName?: string;

  /**
   * LOCAL CUSTOMIZATION (not upstream): per-request timeout of the multi-role
   * AI calls, in seconds (default 180, clamped 30–900). A local model answering
   * a 60-paragraph batch can take longer than the old fixed three minutes.
   */
  roleTimeoutSec?: number;

  /**
   * LOCAL CUSTOMIZATION (not upstream): paragraphs sent to the model per
   * request (default 60, clamped 10–200). Only the three batched role calls
   * read it — create / speakers / cleanup; gender and voice are one-shot.
   */
  roleBatchSize?: number;

  /**
   * LOCAL CUSTOMIZATION (not upstream): how many characters one table may hold
   * before recognition stops creating new ones (default 60, clamped 10–300).
   * Library-wide: the cast of a novel does not change because you opened a
   * different book, and a per-book value meant the same number had to be
   * re-typed for every new book.
   */
  roleMaxCharacters?: number;

  /**
   * LOCAL CUSTOMIZATION (not upstream): temperature of the voice-assignment
   * pass only (0–1, default 0). The other four role-AI tasks are classification
   * work and are pinned to 0 in `roleAi.ts`; voice picking is the one pass the
   * user may want to vary between runs. Raising it trades repeatability for a
   * fresh set of voices on a re-run.
   */
  voiceTemperature?: number;

  /**
   * LOCAL CUSTOMIZATION (not upstream): the 「重新扫描已扫过的章节」 box of the
   * recognition dialog. Remembered because it is a working preference, not a
   * per-run decision — someone who switched model provider still wants the
   * untouched chapters to be the only work.
   */
  roleRescanAll?: boolean;

  spoilerProtection: boolean;
  maxContextChunks: number;
  indexingMode: 'on-demand' | 'background';

  /**
   * Reedy MVP retrieval (Turso vector + Tantivy FTS + CFI citations).
   * MVP is desktop-only — the runtime gate in `selectBackend()` enforces
   * isTauri() regardless of this flag. UI in M1.8 disables the toggle on web.
   */
  reedy?: {
    enabled: boolean;
    /**
     * 'mvp' (default) keeps the Phase 1B path: lookupPassage tool wired
     * through @assistant-ui/react's adapter. 'agent' switches the
     * notebook AI tab to the Phase 4 ReedyAssistant (custom AgentRuntime
     * + thread UI). Requires `reedy.enabled && isTauri() &&
     * runtime === 'agent'` to engage.
     */
    runtime?: 'mvp' | 'agent';
  };
}

export interface TextChunk {
  id: string;
  bookHash: string;
  sectionIndex: number;
  chapterTitle: string;
  text: string;
  embedding?: number[];
  pageNumber: number; // page number using Readest's 1500 chars/page formula
}

export interface ScoredChunk extends TextChunk {
  score: number;
  searchMethod: 'bm25' | 'vector' | 'hybrid';
}

export interface BookIndexMeta {
  bookHash: string;
  bookTitle: string;
  authorName: string;
  totalSections: number;
  totalChunks: number;
  embeddingModel: string;
  lastUpdated: number;
}

export interface IndexingState {
  bookHash: string;
  status: 'idle' | 'indexing' | 'complete' | 'error';
  progress: number;
  chunksProcessed: number;
  totalChunks: number;
  error?: string;
}

export interface EmbeddingProgress {
  current: number;
  total: number;
  phase: 'chunking' | 'embedding' | 'indexing';
}

// stored AI conversation for a book
export interface AIConversation {
  id: string;
  bookHash: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

// single message in an AI conversation
export interface AIMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}
