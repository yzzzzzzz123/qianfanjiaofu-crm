CREATE VIEW "当前项目" AS
SELECT p.name AS "项目名称",
       p.client AS "客户名称",
       p.stage AS "项目阶段",
       p.contract_status AS "合同状态",
       (SELECT group_concat(json_extract(person.value, '$.name'), '、')
          FROM json_each(p.record_json, '$.fields.负责PM') person) AS "负责PM",
       p.product_cents / 100.0 AS "产品金额（元）",
       p.service_cents / 100.0 AS "开发服务包金额（元）",
       p.contract_cents / 100.0 AS "合同总额（元）",
       p.collected_cents / 100.0 AS "已回款金额（元）",
       p.system_receivable_cents / 100.0 AS "新系统应收金额（元）",
       p.system_collected_cents / 100.0 AS "新系统已收金额（元）",
       p.system_outstanding_cents / 100.0 AS "新系统未收金额（元）",
       p.estimated_days AS "评估人天",
       p.actual_days AS "实际人天",
       json_extract(p.record_json, '$.fields.备注') AS "备注",
       p.source_sheet AS "原工作表",
       p.source_row AS "原表行号",
       p.record_id AS "项目记录ID"
FROM current_import c
JOIN projects p ON p.version = c.version
WHERE c.singleton = 1;

CREATE VIEW "当前运维" AS
SELECT o.client AS "客户名称",
       o.project_name AS "原表项目名称",
       p.name AS "关联项目名称",
       json_extract(o.record_json, '$.fields.运维标题') AS "运维标题",
       (SELECT group_concat(json_extract(person.value, '$.name'), '、')
          FROM json_each(o.record_json, '$.fields.运维负责人') person) AS "运维负责人",
       o.expires_on AS "运维到期日",
       o.fee_cents / 100.0 AS "运维费（元）",
       o.server_fee_cents / 100.0 AS "服务器费（元）",
       json_extract(o.record_json, '$.fields.备注') AS "备注",
       o.source_sheet AS "原工作表",
       o.source_row AS "原表行号",
       o.record_id AS "运维记录ID",
       o.project_id AS "关联项目记录ID"
FROM current_import c
JOIN ops o ON o.version = c.version
LEFT JOIN projects p ON p.version = o.version AND p.record_id = o.project_id
WHERE c.singleton = 1;

CREATE VIEW "当前分期回款" AS
SELECT p.name AS "项目名称",
       p.client AS "客户名称",
       r.installment AS "期次",
       r.receivable_cents / 100.0 AS "应收金额（元）",
       r.received_cents / 100.0 AS "实际回款金额（元）",
       r.due_on AS "应收日期",
       r.received_on AS "实际回款日期",
       r.source_sheet AS "原工作表",
       r.source_row AS "原表行号",
       r.record_id AS "分期记录ID",
       r.project_id AS "关联项目记录ID"
FROM current_import c
JOIN payments r ON r.version = c.version
LEFT JOIN projects p ON p.version = r.version AND p.record_id = r.project_id
WHERE c.singleton = 1;

CREATE VIEW "当前阶段" AS
SELECT p.name AS "项目名称",
       p.client AS "客户名称",
       m.name AS "阶段名称",
       m.status AS "阶段状态",
       m.due_on AS "计划完成日期",
       m.original_text AS "来源阶段原文",
       m.source_sheet AS "原工作表",
       m.source_row AS "原表行号",
       m.record_id AS "阶段记录ID",
       m.project_id AS "关联项目记录ID"
FROM current_import c
JOIN milestones m ON m.version = c.version
LEFT JOIN projects p ON p.version = m.version AND p.record_id = m.project_id
WHERE c.singleton = 1;
