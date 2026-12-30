//! One project with something of everything drift judges, for the engine and the graph tests.

use prdm_server::{
    engine::{EngineTx, Project},
    rules::frontmatter_hash::sha256_hex,
    store,
};
use sqlx::PgPool;
use uuid::Uuid;

pub const PROJECT: Uuid = Uuid::from_u128(1);

pub const SEED: &str = r#"
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P "uno" \ ñ', 'prj_0000000000000001');
"#;

fn doc(id: &str, kind: &str, fields: &str, body: &str) -> String {
    format!("---\nid: {id}\ntype: {kind}\ntitle: \"T {id}\"\n{fields}\n---\n\n{body}\n")
}

fn documents() -> Vec<(&'static str, String)> {
    let sections = "## Problema\n\nx\n\n## Impacto esperado\n\nx\n\n## Métrica de éxito\n\nx\n\n## Costo estimado\n\nx";
    let tasks = "## Tareas\n\n- [ ] una";
    vec![
        ("BC-001", doc("BC-001", "BC", "status: approved\njustified_by: [FB-001]\ncreated_at: \"2026-01-02\"", sections)),
        ("FB-001", doc("FB-001", "FB", "status: new\nsource: call\ninforms: [BC-001]", "Pedido con \"comillas\" y \\barra, {llaves} y 'una'.")),
        ("FR-001", doc("FR-001", "FR", "status: approved\njustified_by: [BC-001]", "## Alcance\n\nx")),
        ("SDD-001", doc("SDD-001", "SDD", "status: active\narchitects: [FR-001]\nimpacts_paths: [\"src/**\"]\ntags: [a, b]", tasks)),
        ("ADR-001", doc("ADR-001", "ADR", "status: active\narchitects: [FR-001]\nimpacts_paths: [\"lib/a.ts\"]", tasks)),
        ("WO-001", doc("WO-001", "WO", &format!("status: done\nimplements: [SDD-001]\nblueprint_hashes: {{SDD-001: \"{}\"}}\nsource_task: s1\nassigned_to: \"agent:uno\"", "0".repeat(64)), "Hecha.")),
        ("WO-002", doc("WO-002", "WO", "status: pending\nimplements: [ADR-001]\nsource_task: s2", "Abierta.")),
        ("ART-001", doc("ART-001", "ART", "provides_context_for: [FR-001]", "contexto")),
    ]
}

/// The documents published, a baseline report that covers `SDD-001`, and two commits.
pub async fn seed(pool: &PgPool) -> Project {
    let project = Project::load(pool, "o1", PROJECT).await.unwrap();
    let mut tx = EngineTx::begin(pool, project.clone()).await.unwrap();
    for (id, content) in documents() {
        tx.create_document(&format!("docs/{id}.md"), &content)
            .await
            .unwrap();
    }
    tx.commit(None).await.unwrap();

    let mut tx = store::tenant(pool, "o1").await.unwrap();
    let paths_hash = sha256_hex(r#"["src/**"]"#);
    let statements = [
        format!("INSERT INTO project_code_state (project_id, org_id, impacts_hashes, latest_baseline_head_sha, latest_baseline_branch, latest_baseline_reported_at) \
          VALUES ('{PROJECT}', 'o1', '{{\"SDD-001\": \"{paths_hash}\"}}', 'abcdef1', 'main', '2026-02-03T04:05:06.007Z')"),
        format!("INSERT INTO project_baselines (project_id, org_id, baseline) VALUES ('{PROJECT}', 'o1', \
          '{{\"version\": 1, \"docs\": {{}}, \"governs\": {{\"SDD-001\": {{\"src/a.ts\": \"h0\"}}, \"ADR-001\": {{\"lib/a.ts\": \"z\"}}}}}}')"),
        format!("INSERT INTO project_code_refs (project_id, org_id, blueprint_id, ref_key, path, symbol, hash, hash_algo_version, report_id, head_sha) VALUES \
          ('{PROJECT}', 'o1', 'SDD-001', 'src/a.ts', 'src/a.ts', NULL, 'h1', 1, gen_random_uuid(), 'abcdef1'), \
          ('{PROJECT}', 'o1', 'SDD-001', 'src/b.ts#f', 'src/b.ts', 'f', NULL, 1, gen_random_uuid(), 'abcdef1'), \
          ('{PROJECT}', 'o1', 'SDD-001', 'src/old.ts', 'src/old.ts', NULL, 'h', 0, gen_random_uuid(), 'abcdef1')"),
        format!("INSERT INTO commits (project_id, sha, org_id, trust, author, date, subject, refs, files, parents) VALUES \
          ('{PROJECT}', 'abcdef1', 'o1', 'baseline', 'Ana', '2026-02-01T00:00:00Z', 'uno \"x\"', '{{WO-002}}', '{{lib/a.ts,otro/nuevo.ts}}', '{{0000000}}'), \
          ('{PROJECT}', 'abcdef2', 'o1', 'baseline', 'Ana', '2026-02-02T00:00:00.5Z', 'dos', '{{}}', '{{src/a.ts}}', '{{}}')"),
    ];
    for statement in statements {
        sqlx::query(&statement).execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();
    project
}

/// Runs `node_engine.mjs` and returns what it writes.
pub fn node(args: &[&str]) -> String {
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/support/node_engine.mjs");
    let output = std::process::Command::new("node")
        .arg(script)
        .args(args)
        .output()
        .expect("node runs");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}
