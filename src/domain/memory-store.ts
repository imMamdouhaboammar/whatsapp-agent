import { dirname, join } from 'node:path';
import { AssistantSettingsStore } from './assistant-settings-store';
import { SqliteStore } from './db';
import type { InboundMessageOptions } from './inbound-job-ledger';
import type {
  AgentDraft,
  AgentMode,
  ChatMessage,
  ConversationFold,
  ChatSummary,
  ContactDossier,
  ContactStage
} from './types';

export interface MemoryStoreOptions {
  dataDir?: string;
  maxHistoryPerChat?: number;
  dbPath?: string;
  brandId?: string;
}

export class MemoryStore {
  private dataDir: string;
  private sqlite: SqliteStore;
  private assistantSettings: AssistantSettingsStore;

  constructor(options: MemoryStoreOptions = {}) {
    this.dataDir = options.dataDir ?? './data';

    const dbPath = options.dbPath ?? (
      this.dataDir === ':memory:'
        ? ':memory:'
        : join(this.dataDir, 'fable_whatsapp.db')
    );

    this.assistantSettings = new AssistantSettingsStore(dbPath === ':memory:' ? undefined : join(dirname(dbPath),'assistant-config'));
    this.sqlite = new SqliteStore({
      dbPath,
      brandId: options.brandId,
      legacyDataDir: this.dataDir !== ':memory:' ? this.dataDir : undefined
    });
  }

  addMessage(msg: ChatMessage): ChatMessage {
    this.sqlite.saveMessage(msg);
    return this.sqlite.getMessage(msg.chatId, msg.id) ?? msg;
  }

  updateMessageStatus(chatId: string, messageId: string, status: NonNullable<ChatMessage['status']>): ChatMessage['status'] | undefined {
    return this.sqlite.updateMessageStatus(chatId, messageId, status);
  }

  addReaction(chatId: string, messageId: string, emoji: string) {
    this.sqlite.addReaction(chatId, messageId, emoji);
  }

  getMessages(chatId: string, limit = 20): ChatMessage[] {
    return this.sqlite.getMessages(chatId, limit);
  }

  getMessage(chatId: string, messageId: string): ChatMessage | undefined {
    return this.sqlite.getMessage(chatId, messageId);
  }

  saveFold(fold: ConversationFold): void {
    this.sqlite.getFoldRepository().saveFold(fold);
  }

  getFold(id: string): ConversationFold | undefined {
    return this.sqlite.getFoldRepository().getFold(id);
  }

  getFolds(chatId: string, tier?: 1 | 2 | 3, limit = 500): ConversationFold[] {
    return this.sqlite.getFoldRepository().getFolds(chatId, tier, limit);
  }

  getPendingTier1Folds(chatId: string, limit = 5): ConversationFold[] {
    return this.sqlite.getFoldRepository().getPendingTier1Folds(chatId, limit);
  }

  getPendingTier2Folds(chatId: string, limit = 5): ConversationFold[] {
    return this.sqlite.getFoldRepository().getPendingTier2Folds(chatId, limit);
  }

  getRecentFolds(chatId: string, tier: 1 | 2 | 3, limit = 20): ConversationFold[] {
    return this.sqlite.getFoldRepository().getRecentFolds(chatId, tier, limit);
  }

  getFoldMessages(id: string): ChatMessage[] {
    return this.sqlite.getFoldRepository().getFoldMessages(id);
  }

  getMessageWindow(chatId: string, messageId: string, radius = 2): ChatMessage[] {
    return this.sqlite.getFoldRepository().getMessageWindow(chatId, messageId, radius);
  }

  getUnfoldedMessages(chatId: string, keepRecentCount = 10): ChatMessage[] {
    return this.sqlite.getFoldRepository().getUnfoldedMessages(chatId, keepRecentCount);
  }

  searchMemory(chatId: string, query: string, limit = 25) {
    return this.sqlite.getFoldRepository().searchMemory(chatId, query, limit);
  }

  saveChat(chat: ChatSummary): void {
    this.sqlite.saveChat(chat);
  }

  listChats(): ChatSummary[] {
    return this.sqlite.listChats();
  }

  loadAssistantSettings(scope: string): unknown { return this.assistantSettings.load(scope); }
  saveAssistantSettings(scope: string, settings: unknown): void { this.assistantSettings.save(scope,settings); }

  getDataDir(): string {
    return this.dataDir;
  }

  getChat(chatId: string): ChatSummary | undefined {
    return this.sqlite.getChat(chatId);
  }

  setChatMode(chatId: string, mode: AgentMode) {
    this.sqlite.setChatMode(chatId, mode);
  }

  markChatRead(chatId: string) {
    this.sqlite.markChatRead(chatId);
  }

  saveDraft(draft: AgentDraft) {
    this.sqlite.saveDraft(draft);
  }

  getDraft(id: string): AgentDraft | undefined {
    return this.sqlite.getDraft(id);
  }

  getPendingDrafts(chatId?: string): AgentDraft[] {
    return this.sqlite.getPendingDrafts(chatId);
  }

  updateDraftStatus(
    id: string,
    status: AgentDraft['status'],
    newReply?: string
  ): AgentDraft | undefined {
    return this.sqlite.updateDraftStatus(id, status, newReply);
  }

  // --- Entity Cognition & Dossier API ---
  getDossier(chatId: string): ContactDossier | undefined {
    return this.sqlite.getDossier(chatId);
  }

  saveDossier(dossier: ContactDossier) {
    this.sqlite.saveDossier(dossier);
  }

  addFactToDossier(chatId: string, fact: string) {
    this.sqlite.addFactToDossier(chatId, fact);
  }

  addCommitmentToDossier(chatId: string, commitment: string) {
    this.sqlite.addCommitmentToDossier(chatId, commitment);
  }

  updateDossierExtracts(chatId: string, updates: { facts?: string[]; commitments?: string[]; stage?: ContactStage }) {
    this.sqlite.updateDossierExtracts(chatId, updates);
  }

  // --- Contact Memory & Preferences ---
  saveContactMemory(brandId: string, jid: string, content: string) {
    return this.sqlite.saveContactMemory(brandId, jid, content);
  }

  getContactMemories(brandId: string, jid: string) {
    return this.sqlite.getContactMemories(brandId, jid);
  }

  deleteContactMemory(brandId: string, jid: string, memoryId: string) {
    return this.sqlite.deleteContactMemory(brandId, jid, memoryId);
  }

  clearContactMemories(brandId: string, jid: string) {
    return this.sqlite.clearContactMemories(brandId, jid);
  }

  setChatStyle(chatId: string, style: string) {
    const existing = this.sqlite.getDossier(chatId);
    if (existing) {
      existing.preferredTone = style;
      this.sqlite.saveDossier(existing);
    } else {
      this.sqlite.saveDossier({
        chatId,
        name: chatId,
        preferredTone: style,
        stage: 'lead',
        facts: [],
        commitments: [],
        updatedAt: Date.now()
      });
    }
  }

  getChatStyle(chatId: string): string | undefined {
    return this.sqlite.getDossier(chatId)?.preferredTone;
  }

  // --- Learning States & Reflections ---

  saveLearningState(brandId: string, stateType: 'workbook' | 'notebook', content: string): void {
    this.sqlite.saveLearningState(brandId, stateType, content);
  }

  getLearningState(brandId: string, stateType: 'workbook' | 'notebook') {
    return this.sqlite.getLearningState(brandId, stateType);
  }

  saveReflectionRun(record: Parameters<SqliteStore['saveReflectionRun']>[0]): void {
    this.sqlite.saveReflectionRun(record);
  }

  getReflectionRuns(chatId?: string, limit = 20) {
    return this.sqlite.getReflectionRuns(chatId, limit);
  }

  getSqliteStore(): SqliteStore {
    return this.sqlite;
  }

  getSendLedger() {
    return this.sqlite.getSendLedger();
  }

  getInboundJobLedger() {
    return this.sqlite.getInboundJobLedger();
  }

  getBroadcastStore() {
    return this.sqlite.getBroadcastStore();
  }

  saveInboundMessageWithJob(msg: ChatMessage, options: InboundMessageOptions) {
    return this.sqlite.saveInboundMessageWithJob(msg, options);
  }

  deleteChat(chatId: string): boolean {
    return this.sqlite.deleteChat(chatId);
  }

  clearChatMessages(chatId: string): boolean {
    return this.sqlite.clearChatMessages(chatId);
  }

  clearAllChats() {
    return this.sqlite.clearAllChats();
  }

  clearAllDrafts() {
    return this.sqlite.clearAllDrafts();
  }

  clearAllMemories() {
    return this.sqlite.clearAllMemories();
  }

  clearAllLearning() {
    return this.sqlite.clearAllLearning();
  }

  getStorageStats() {
    return this.sqlite.getStorageStats();
  }

  /** WA-011: real write-commit probe for doctor diagnostics. */
  verifyWriteCommit(): boolean {
    return this.sqlite.verifyWriteCommit();
  }

  checkpointAndVacuum() {
    this.sqlite.checkpointAndVacuum();
  }

  resetAll() {
    return this.sqlite.resetAll();
  }

  close() {
    this.sqlite.close();
  }
}
