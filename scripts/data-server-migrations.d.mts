import type Database from 'better-sqlite3'

export function runMigrations(db: Database.Database, admitWrite?: () => void): void
