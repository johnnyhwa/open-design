import type { ChatMessage, NdscSnapshotFile, NdscSnapshotMessage, ProjectFile } from '@open-design/contracts';
import { basename } from 'node:path';
import { kindFor, mimeFor } from '../../projects.js';
import type { NdscMirrorEntry } from './mirror.js';

export const snapshotHistoryPath = 'ndsc-snapshot-history/';
const raw = (id: string, path: string) => `/api/projects/${id}/raw/${path.split('/').map(encodeURIComponent).join('/')}`;

export function mirrorFile(entry: NdscMirrorEntry, path: string): ProjectFile | undefined {
  const file = entry.manifest.files.find((candidate) => candidate.path === path);
  return file && mirrorFileDto(entry, file);
}

export function mirrorFileDto(entry: NdscMirrorEntry, { path, bytes }: NdscSnapshotFile): ProjectFile {
  return { name: path, path, type: 'file', mtime: entry.manifest.project.updatedAt,
    size: bytes, kind: kindFor(path), mime: mimeFor(path) };
}

export function mirrorMessage(entry: NdscMirrorEntry, message: NdscSnapshotMessage): ChatMessage {
  const projected: ChatMessage = { id: message.id, role: message.role, content: message.content, createdAt: message.createdAt };
  if (message.agentName !== null) projected.agentName = message.agentName;
  if (message.startedAt !== null) projected.startedAt = message.startedAt;
  if (message.endedAt !== null) projected.endedAt = message.endedAt;
  if (message.outcome !== null) projected.runStatus = message.outcome;
  projected.events = [];
  projected.producedFiles = [];
  projected.artifactRefs = [];
  projected.attachments = [];
  for (const attachment of message.attachments) {
    const file = mirrorFile(entry, attachment.path);
    if (file) projected.attachments.push({ path: attachment.path, name: basename(attachment.path),
      kind: file.kind === 'image' ? 'image' : 'file', size: file.size });
  }
  for (const [index, event] of message.events.entries()) {
    if (event.kind === 'artifact' && event.file) {
      const file = mirrorFile(entry, event.file.path);
      if (!file) continue;
      projected.producedFiles.push(file);
      const preview = event.preview?.path ?? (event.file.path.startsWith(snapshotHistoryPath) ? event.file.path : null);
      projected.artifactRefs.push({ id: `${message.id}:${index}`, label: file.path ?? file.name, kind: file.kind,
        displayPolicy: 'immutable_snapshot', snapshotState: preview ? 'ready' : 'legacy_unavailable',
        ...(preview ? { snapshotUrl: raw(entry.id, preview) } : {}) });
    } else if (event.kind === 'output') {
      projected.events.push({ kind: 'text', text: event.text });
    } else if (event.kind === 'status') {
      projected.events.push({ kind: 'status', label: event.label, detail: event.text });
    } else {
      const text = [event.label, event.text].filter(Boolean).join('\n');
      if (text) projected.events.push({ kind: 'thinking', text });
    }
  }
  if (message.role === 'assistant' && message.content.trim() &&
      !projected.events.some((event) => event.kind === 'text' && event.text.trim())) {
    projected.events.push({ kind: 'text', text: message.content });
  }
  return projected;
}
