# Glossary for interface copy

Spanish (`es`) is the reference, but **do not translate word by word**. Read the component that shows the
string, understand what the person does there, and write what a native product team would write.

## The product in one paragraph

Centurion is a software factory. An initiative moves along a production line of stations, from an idea to
delivered code: business case (BC) → product (PRD or FR) → technical design (SDD or ADR, a "blueprint") →
planning (work orders generated) → build (work orders in progress) → delivered. The line "stops" at a station
when something there is wrong, as in lean manufacturing. Drift is a difference between what the documents say
and what the code does, detected by CI.

## Terms

| es | en | zh | Meaning |
|---|---|---|---|
| Planta | Production line (short: Line) | 生产线 (short: 产线) | The project's home screen: the board of initiatives on the line. A manufacturing plant, never a floor of a building. |
| línea | line | 产线 | The production line itself. |
| estación | station | 工站 | A step of the line. |
| línea parada / iniciativa parada | line stopped / stopped | 停线 / 已停线 | Lean "stop the line": blocked until fixed. |
| iniciativa | initiative | 事项 (not 项目计划, which reads as "project plan") | One row of the line: a BC with its PRD/FR. |
| Entrada (station) | Intake | 需求入口 | First station: ideas and feedback not yet assessed. |
| Bandeja de entrada (screen) | Inbox | 收件箱 | Screen where feedback and artifacts are triaged. |
| Caso de negocio | Business case | 商业论证 | Station and document type BC. |
| Producto | Product | 产品 | Station of the PRD/FR. |
| Diseño técnico | Technical design | 技术设计 | Station of the SDD/ADR. |
| Planificación | Planning | 排期 | Work orders generated, not started. |
| Construcción (station) | Build | 构建 | Work orders in progress. |
| Entregado | Delivered | 已交付 | Last station. |
| Construir (screen) | Build | 构建 | Screen to write documents and designs by chatting with the agent. |
| orden de trabajo | work order (short: order) | 工单 | A unit of work claimed by a person or an agent. |
| reclamar | claim | 认领 | Take a work order. |
| blueprint | blueprint | 蓝图 | A published SDD or ADR, which governs code. |
| Árbol de features | Feature tree | 功能树 | |
| Drift | Drift | Drift | Product term, not translated. |
| reconocer drift | acknowledge drift | 确认 Drift | Accept the difference and move the baseline. |
| agente | agent | 智能体 (not 代理, "proxy") | The AI agent. |
| commit | commit | 提交 | |
| handle | handle | 用户代号 | The `dev:<handle>` identity of a person. |
| triaje | triage | 分类 | |
| descartar | dismiss | 忽略 | Inbox items and feedback. |
| artefacto | artifact | 资料 | Document type ART. |
| feature request | feature request | 功能请求 | Document type FR. |
| sistema de diseño | design system | 设计系统 | |
| bifurcar (conversación) | fork | 分叉 | |
| pantalla | screen | 页面 | A screen of a design. |
| captura | screenshot | 截图 | |
| id, sha | ID, SHA | ID, SHA | Upper case. |

Not translated: document type codes (BC, PRD, FR, SDD, ADR, WO), product names, code identifiers, commit trailers.

A station has the same name on every screen.
