use std::{path::Path, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use sqlx::{
    sqlite::{SqliteArguments, SqliteConnectOptions, SqliteConnection, SqliteValueRef},
    Column, ConnectOptions, Executor, Row, Sqlite, TypeInfo, Value, ValueRef,
};
use tauri::{Manager, State};
use tokio::sync::Mutex;

use super::{ensure_private_dir, set_private_file_mode, DB_FILE_NAME};

const DATABASE_TRANSACTION_TTL: Duration = Duration::from_secs(120);

#[derive(Default)]
pub(crate) struct ShikinDbState {
    pub(crate) inner: Mutex<ShikinDbInner>,
}

#[derive(Default)]
pub(crate) struct ShikinDbInner {
    connection: Option<SqliteConnection>,
    pub(crate) active_transaction_id: Option<String>,
    transaction_generation: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShikinDbStatement {
    transaction_id: String,
    query: String,
    values: Vec<JsonValue>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShikinDbExecuteResult {
    rows_affected: u64,
    last_insert_id: i64,
}

pub(crate) async fn open_sqlite_connection_at_path(path: &Path) -> Result<SqliteConnection, String> {
    let mut connection = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .connect()
        .await
        .map_err(|error| error.to_string())?;
    connection
        .execute("PRAGMA foreign_keys = ON")
        .await
        .map_err(|error| error.to_string())?;

    Ok(connection)
}

async fn open_shikin_sqlite_connection(app: &tauri::AppHandle) -> Result<SqliteConnection, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    ensure_private_dir(&app_data_dir).map_err(|error| error.to_string())?;

    let db_path = app_data_dir.join(DB_FILE_NAME);
    let connection = open_sqlite_connection_at_path(&db_path).await?;
    if db_path.exists() {
        set_private_file_mode(&db_path).map_err(|error| error.to_string())?;
    }

    Ok(connection)
}

fn bind_json_values<'q>(
    mut query: sqlx::query::Query<'q, Sqlite, SqliteArguments<'q>>,
    values: Vec<JsonValue>,
) -> sqlx::query::Query<'q, Sqlite, SqliteArguments<'q>> {
    for value in values {
        query = match value {
            JsonValue::Null => query.bind(None::<JsonValue>),
            JsonValue::Bool(value) => query.bind(value),
            JsonValue::Number(value) => {
                if let Some(value) = value.as_i64() {
                    query.bind(value)
                } else if let Some(value) = value.as_u64() {
                    query.bind(value as i64)
                } else {
                    query.bind(value.as_f64().unwrap_or_default())
                }
            }
            JsonValue::String(value) => query.bind(value),
            value => query.bind(value),
        };
    }

    query
}

fn sqlite_value_to_json(value: SqliteValueRef<'_>) -> Result<JsonValue, String> {
    if value.is_null() {
        return Ok(JsonValue::Null);
    }

    let json = match value.type_info().name() {
        "TEXT" => value
            .to_owned()
            .try_decode::<String>()
            .map(JsonValue::String)
            .unwrap_or(JsonValue::Null),
        "REAL" => value
            .to_owned()
            .try_decode::<f64>()
            .map(JsonValue::from)
            .unwrap_or(JsonValue::Null),
        "INTEGER" | "NUMERIC" => value
            .to_owned()
            .try_decode::<i64>()
            .map(JsonValue::from)
            .unwrap_or(JsonValue::Null),
        "BOOLEAN" => value
            .to_owned()
            .try_decode::<bool>()
            .map(JsonValue::Bool)
            .unwrap_or(JsonValue::Null),
        "BLOB" => value
            .to_owned()
            .try_decode::<Vec<u8>>()
            .map(|bytes| bytes.into_iter().map(JsonValue::from).collect())
            .map(JsonValue::Array)
            .unwrap_or(JsonValue::Null),
        "NULL" => JsonValue::Null,
        other => return Err(format!("unsupported SQLite datatype: {other}")),
    };

    Ok(json)
}

async fn execute_on_shikin_connection(
    connection: &mut SqliteConnection,
    query: String,
    values: Vec<JsonValue>,
) -> Result<ShikinDbExecuteResult, String> {
    let result = bind_json_values(sqlx::query(&query), values)
        .execute(connection)
        .await
        .map_err(|error| error.to_string())?;

    Ok(ShikinDbExecuteResult {
        rows_affected: result.rows_affected(),
        last_insert_id: result.last_insert_rowid(),
    })
}

async fn select_on_shikin_connection(
    connection: &mut SqliteConnection,
    query: String,
    values: Vec<JsonValue>,
) -> Result<Vec<serde_json::Map<String, JsonValue>>, String> {
    let rows = bind_json_values(sqlx::query(&query), values)
        .fetch_all(connection)
        .await
        .map_err(|error| error.to_string())?;
    let mut result = Vec::with_capacity(rows.len());

    for row in rows {
        let mut object = serde_json::Map::new();
        for (index, column) in row.columns().iter().enumerate() {
            let value = row.try_get_raw(index).map_err(|error| error.to_string())?;
            object.insert(column.name().to_string(), sqlite_value_to_json(value)?);
        }
        result.push(object);
    }

    Ok(result)
}

fn ensure_active_transaction<'a>(
    state: &'a mut ShikinDbInner,
    transaction_id: &str,
) -> Result<&'a mut SqliteConnection, String> {
    match state.active_transaction_id.as_deref() {
        Some(active_transaction_id) if active_transaction_id == transaction_id => state
            .connection
            .as_mut()
            .ok_or_else(|| "database transaction connection is not available".to_string()),
        Some(_) => Err("another database transaction is active".to_string()),
        None => Err("no database transaction is active".to_string()),
    }
}

impl ShikinDbInner {
    async fn begin(
        &mut self,
        mut connection: SqliteConnection,
        transaction_id: String,
    ) -> Result<u64, String> {
        connection
            .execute("BEGIN IMMEDIATE")
            .await
            .map_err(|error| error.to_string())?;
        self.connection = Some(connection);
        self.active_transaction_id = Some(transaction_id);
        self.transaction_generation = self.transaction_generation.wrapping_add(1);
        Ok(self.transaction_generation)
    }

    async fn commit(&mut self, transaction_id: &str) -> Result<(), String> {
        let connection = ensure_active_transaction(self, transaction_id)?;
        connection
            .execute("COMMIT")
            .await
            .map_err(|error| error.to_string())?;
        self.active_transaction_id = None;
        self.connection = None;
        Ok(())
    }

    async fn rollback(&mut self, transaction_id: &str) -> Result<(), String> {
        let connection = ensure_active_transaction(self, transaction_id)?;
        let result = connection.execute("ROLLBACK").await;
        self.active_transaction_id = None;
        self.connection = None;
        result.map(|_| ()).map_err(|error| error.to_string())
    }

    async fn expire(&mut self, transaction_id: &str, generation: u64) {
        if self.transaction_generation == generation {
            let _ = self.rollback(transaction_id).await;
        }
    }
}

#[tauri::command]
pub(crate) async fn shikin_db_tx_begin(
    app: tauri::AppHandle,
    state: State<'_, ShikinDbState>,
    transaction_id: String,
) -> Result<(), String> {
    let mut guard = state.inner.lock().await;
    if guard.active_transaction_id.is_some() {
        return Err("another database transaction is already active".to_string());
    }

    let connection = open_shikin_sqlite_connection(&app).await?;
    let generation = guard.begin(connection, transaction_id.clone()).await?;
    drop(guard);

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(DATABASE_TRANSACTION_TTL).await;
        let state = app.state::<ShikinDbState>();
        let mut guard = state.inner.lock().await;
        guard.expire(&transaction_id, generation).await;
    });

    Ok(())
}

#[tauri::command]
pub(crate) async fn shikin_db_tx_execute(
    state: State<'_, ShikinDbState>,
    statement: ShikinDbStatement,
) -> Result<ShikinDbExecuteResult, String> {
    let mut guard = state.inner.lock().await;
    let connection = ensure_active_transaction(&mut guard, &statement.transaction_id)?;
    execute_on_shikin_connection(connection, statement.query, statement.values).await
}

#[tauri::command]
pub(crate) async fn shikin_db_tx_query(
    state: State<'_, ShikinDbState>,
    statement: ShikinDbStatement,
) -> Result<Vec<serde_json::Map<String, JsonValue>>, String> {
    let mut guard = state.inner.lock().await;
    let connection = ensure_active_transaction(&mut guard, &statement.transaction_id)?;
    select_on_shikin_connection(connection, statement.query, statement.values).await
}

#[tauri::command]
pub(crate) async fn shikin_db_tx_commit(
    state: State<'_, ShikinDbState>,
    transaction_id: String,
) -> Result<(), String> {
    state.inner.lock().await.commit(&transaction_id).await
}

#[tauri::command]
pub(crate) async fn shikin_db_tx_rollback(
    state: State<'_, ShikinDbState>,
    transaction_id: String,
) -> Result<(), String> {
    state.inner.lock().await.rollback(&transaction_id).await
}

#[cfg(test)]
mod tests {
    use super::super::backup_suffix;
    use super::*;
    use std::{env, fs, path::PathBuf, process};

    fn temp_test_dir(name: &str) -> PathBuf {
        let path = env::temp_dir().join(format!(
            "shikin-{name}-{}-{}",
            process::id(),
            backup_suffix()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn shikin_db_transaction_helpers_commit_on_one_connection() {
        tauri::async_runtime::block_on(async {
            let root = temp_test_dir("db-tx-commit");
            let db_path = root.join(DB_FILE_NAME);
            let mut connection = open_sqlite_connection_at_path(&db_path).await.unwrap();

            execute_on_shikin_connection(
                &mut connection,
                "CREATE TABLE accounts (id TEXT PRIMARY KEY, balance INTEGER NOT NULL)".into(),
                vec![],
            )
            .await
            .unwrap();
            execute_on_shikin_connection(&mut connection, "BEGIN IMMEDIATE".into(), vec![])
                .await
                .unwrap();
            execute_on_shikin_connection(
                &mut connection,
                "INSERT INTO accounts (id, balance) VALUES (?, ?)".into(),
                vec![JsonValue::String("acct-1".into()), JsonValue::from(100)],
            )
            .await
            .unwrap();
            execute_on_shikin_connection(
                &mut connection,
                "UPDATE accounts SET balance = balance - ? WHERE id = ?".into(),
                vec![JsonValue::from(25), JsonValue::String("acct-1".into())],
            )
            .await
            .unwrap();
            execute_on_shikin_connection(&mut connection, "COMMIT".into(), vec![])
                .await
                .unwrap();

            let rows = select_on_shikin_connection(
                &mut connection,
                "SELECT balance FROM accounts WHERE id = ?".into(),
                vec![JsonValue::String("acct-1".into())],
            )
            .await
            .unwrap();

            assert_eq!(rows[0].get("balance"), Some(&JsonValue::from(75)));
            fs::remove_dir_all(root).unwrap();
        });
    }

    #[test]
    fn shikin_db_transaction_helpers_rollback_on_one_connection() {
        tauri::async_runtime::block_on(async {
            let root = temp_test_dir("db-tx-rollback");
            let db_path = root.join(DB_FILE_NAME);
            let mut connection = open_sqlite_connection_at_path(&db_path).await.unwrap();

            execute_on_shikin_connection(
                &mut connection,
                "CREATE TABLE transactions (id TEXT PRIMARY KEY, amount INTEGER NOT NULL)".into(),
                vec![],
            )
            .await
            .unwrap();
            execute_on_shikin_connection(&mut connection, "BEGIN IMMEDIATE".into(), vec![])
                .await
                .unwrap();
            execute_on_shikin_connection(
                &mut connection,
                "INSERT INTO transactions (id, amount) VALUES (?, ?)".into(),
                vec![JsonValue::String("tx-1".into()), JsonValue::from(1200)],
            )
            .await
            .unwrap();
            execute_on_shikin_connection(&mut connection, "ROLLBACK".into(), vec![])
                .await
                .unwrap();

            let rows = select_on_shikin_connection(
                &mut connection,
                "SELECT COUNT(*) AS count FROM transactions".into(),
                vec![],
            )
            .await
            .unwrap();

            assert_eq!(rows[0].get("count"), Some(&JsonValue::from(0)));
            fs::remove_dir_all(root).unwrap();
        });
    }

    #[test]
    fn shikin_db_stale_rollback_after_expiry_preserves_the_new_owner() {
        tauri::async_runtime::block_on(async {
            let root = temp_test_dir("db-tx-stale-rollback");
            let db_path = root.join(DB_FILE_NAME);
            let mut first = open_sqlite_connection_at_path(&db_path).await.unwrap();
            first
                .execute("CREATE TABLE entries (amount INTEGER NOT NULL)")
                .await
                .unwrap();

            let mut state = ShikinDbInner::default();
            let generation = state.begin(first, "A".into()).await.unwrap();
            ensure_active_transaction(&mut state, "A")
                .unwrap()
                .execute("INSERT INTO entries VALUES (100)")
                .await
                .unwrap();
            state.expire("A", generation).await;

            let second = open_sqlite_connection_at_path(&db_path).await.unwrap();
            state.begin(second, "B".into()).await.unwrap();
            ensure_active_transaction(&mut state, "B")
                .unwrap()
                .execute("INSERT INTO entries VALUES (200)")
                .await
                .unwrap();

            let stale_rollback = state.rollback("A").await;
            let commit = state.commit("B").await;
            drop(state);
            let mut reader = open_sqlite_connection_at_path(&db_path).await.unwrap();
            let amounts = sqlx::query_scalar::<_, i64>("SELECT amount FROM entries")
                .fetch_all(&mut reader)
                .await
                .unwrap();
            drop(reader);
            fs::remove_dir_all(root).unwrap();

            assert_eq!(
                stale_rollback.unwrap_err(),
                "another database transaction is active"
            );
            commit.unwrap();
            assert_eq!(amounts, vec![200]);
        });
    }
}
