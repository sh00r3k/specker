import { customType, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

// drizzle-orm/pg-core has no built-in bytea column helper
const bytea = customType<{ data: Buffer; default: false }>({
  dataType() { return 'bytea' },
})

export type VaultEntryId = string & { readonly __brand: 'VaultEntryId' }

export const vaultEntriesTable = pgTable('vault_entries', {
  id:         uuid('id').primaryKey().defaultRandom(),
  key:        varchar('key', { length: 128 }).notNull().unique(),
  // ciphertext and nonce are libsodium secretbox outputs; plaintext never enters the DB (BR-203)
  ciphertext: bytea('ciphertext').notNull(),
  nonce:      bytea('nonce').notNull(),
  createdAt:  timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt:  timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export type VaultEntry    = typeof vaultEntriesTable.$inferSelect
export type NewVaultEntry = typeof vaultEntriesTable.$inferInsert
