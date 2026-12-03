import { relations } from 'drizzle-orm'
import { pipelineRunsTable } from './orchestration/pipeline-runs.js'
import { stageRunsTable } from './orchestration/stage-runs.js'
import { toolInvocationsTable } from './tools/tool-invocations.js'
import { llmCallsTable } from './llm/llm-calls.js'
import { projectsTable } from './memory/projects.js'
import { notesTable } from './memory/notes.js'
import { embeddingChunksTable } from './memory/embedding-chunks.js'
import { gpuSessionsTable } from './gpu/gpu-sessions.js'

export const pipelineRunsRelations = relations(pipelineRunsTable, ({ many }) => ({
  stageRuns:       many(stageRunsTable),
  toolInvocations: many(toolInvocationsTable),
  llmCalls:        many(llmCallsTable),
}))

export const stageRunsRelations = relations(stageRunsTable, ({ one, many }) => ({
  pipelineRun:     one(pipelineRunsTable, {
    fields:     [stageRunsTable.pipelineRunId],
    references: [pipelineRunsTable.id],
  }),
  gpuSession:      one(gpuSessionsTable, {
    fields:     [stageRunsTable.gpuSessionId],
    references: [gpuSessionsTable.id],
  }),
  toolInvocations: many(toolInvocationsTable),
  llmCalls:        many(llmCallsTable),
}))

export const gpuSessionsRelations = relations(gpuSessionsTable, ({ many }) => ({
  stageRuns: many(stageRunsTable),
}))

export const toolInvocationsRelations = relations(toolInvocationsTable, ({ one }) => ({
  pipelineRun: one(pipelineRunsTable, {
    fields:     [toolInvocationsTable.pipelineRunId],
    references: [pipelineRunsTable.id],
  }),
  stageRun: one(stageRunsTable, {
    fields:     [toolInvocationsTable.stageRunId],
    references: [stageRunsTable.id],
  }),
}))

export const llmCallsRelations = relations(llmCallsTable, ({ one }) => ({
  pipelineRun: one(pipelineRunsTable, {
    fields:     [llmCallsTable.pipelineRunId],
    references: [pipelineRunsTable.id],
  }),
  stageRun: one(stageRunsTable, {
    fields:     [llmCallsTable.stageRunId],
    references: [stageRunsTable.id],
  }),
}))

export const projectsRelations = relations(projectsTable, ({ many }) => ({
  notes:           many(notesTable),
  embeddingChunks: many(embeddingChunksTable),
}))

export const notesRelations = relations(notesTable, ({ one }) => ({
  project: one(projectsTable, {
    fields:     [notesTable.projectId],
    references: [projectsTable.id],
  }),
}))

export const embeddingChunksRelations = relations(embeddingChunksTable, ({ one }) => ({
  project: one(projectsTable, {
    fields:     [embeddingChunksTable.projectId],
    references: [projectsTable.id],
  }),
}))
