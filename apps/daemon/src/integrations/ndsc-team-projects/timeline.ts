import { createHash } from 'node:crypto';
import {
  isNdscSnapshotId, type ChatArtifactRef, type ChatMessage, type NdscSnapshotFileRef, type NdscSnapshotTimeline,
  type NdscSnapshotTimelineEvent, type PersistedAgentEvent,
} from '@open-design/contracts';
import { redactPromptText } from '../../prompt-telemetry.js';

export type SnapshotHistory = readonly { id: string; title: string; messages: readonly ChatMessage[] }[];
type Terminal = { outcome: 'succeeded' | 'failed' | 'canceled'; startedAt?: number; endedAt?: number };
export type SnapshotHistoryLookups = {
  file(path: string): NdscSnapshotFileRef | undefined;
  artifact?(ref: ChatArtifactRef): NdscSnapshotFileRef | undefined;
  artifactPath?(ref: ChatArtifactRef): string | undefined;
  terminal?(runId: string): Terminal | undefined;
};

function timestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function historicalId(id: string, scope: string): string {
  if (isNdscSnapshotId(id)) return id;
  const hash = createHash('sha256').update(JSON.stringify([scope, id])).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function event(kind: NdscSnapshotTimelineEvent['kind'], at: number, label: string, text: string,
  file: NdscSnapshotFileRef | null = null): NdscSnapshotTimelineEvent {
  return { kind, at, label: redactPromptText(label).slice(0, 512), text: redactPromptText(text), file };
}

function toolInput(input: unknown): string {
  return JSON.stringify(input, (key: string, value: unknown) =>
    /^(?:authorization|cookie|set-cookie|api[_-]?key|password|passwd|secret|token|private[_-]?key|(?:access|refresh|session)[_-]?token)$/iu.test(key)
      ? '[REDACTED]' : value) ?? '';
}

function displayEvent(input: PersistedAgentEvent, fallbackAt: number): NdscSnapshotTimelineEvent | undefined {
  switch (input.kind) {
    case 'status': return event('status', fallbackAt, input.label, input.detail ?? '');
    case 'thinking': return event('step', fallbackAt, '', input.text);
    case 'text': return event('output', fallbackAt, '', input.text);
    case 'tool_use': return event('tool-call', timestamp(input.startedAt) ?? fallbackAt, input.name, toolInput(input.input));
    case 'tool_result': return event('tool-result', timestamp(input.completedAt) ?? fallbackAt, input.isError ? 'error' : '', input.content);
    case 'next_steps': return event('step', fallbackAt, 'next steps', input.suggestions.join('\n'));
    case 'live_artifact': return event('status', fallbackAt, input.title, input.action);
    case 'live_artifact_refresh': return event('status', fallbackAt, input.title ?? '', input.phase);
    default: return undefined;
  }
}

export function projectSnapshotTimeline(projectId: string, history: SnapshotHistory, lookups: SnapshotHistoryLookups): NdscSnapshotTimeline {
  return { schema: 1, conversations: history.map((conversation) => ({
    id: historicalId(conversation.id, projectId), title: redactPromptText(conversation.title).slice(0, 512),
    messages: conversation.messages.map((message) => {
      const run = message.runId ? lookups.terminal?.(message.runId) : undefined;
      const createdAt = timestamp(message.createdAt) ?? 0;
      const startedAt = timestamp(run?.startedAt ?? message.startedAt);
      const endedAt = timestamp(run?.endedAt ?? message.endedAt);
      const status = run?.outcome ?? message.runStatus;
      const outcome = status === 'succeeded' || status === 'failed' || status === 'canceled' ? status : null;
      const at = startedAt ?? createdAt;
      const events = (message.events ?? []).flatMap((input) => {
        const projected = displayEvent(input, at);
        return projected ? [projected] : [];
      });
      const emitted = new Set<string>();
      function appendArtifact(label: string, ref: NdscSnapshotFileRef | undefined, preview?: NdscSnapshotFileRef) {
        if (!ref || emitted.has(ref.path)) return;
        emitted.add(ref.path);
        events.push({ ...event('artifact', endedAt ?? at, label, '', ref), ...(preview ? { preview } : {}) });
      }
      for (const ref of message.artifactRefs ?? []) {
        const path = lookups.artifactPath?.(ref) ?? ref.label;
        const preview = lookups.artifact?.(ref);
        appendArtifact(ref.label, lookups.file(path) ?? preview, preview);
      }
      for (const ref of message.producedFiles ?? []) appendArtifact(ref.name, lookups.file(ref.path ?? ref.name));
      const attachments = (message.attachments ?? []).flatMap(({ path }) => {
        const ref = lookups.file(path);
        return ref ? [ref] : [];
      });
      return {
        id: historicalId(message.id, projectId), role: message.role, content: redactPromptText(message.content),
        agentName: message.agentName ? redactPromptText(message.agentName).slice(0, 128) : null,
        createdAt, startedAt, endedAt, outcome, events, attachments,
      };
    }),
  })) };
}
