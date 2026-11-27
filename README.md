# 千帆交付 CRM

项目经理在工作台维护交付计划、工时、客户沟通、风险、分期回款和运维。管理员可按岗位权限查看团队项目。正式工作台使用独立的钉钉企业身份。[交付 CRM](https://qfspark.thousand-sails.com/qfjiaofu-crm/)

## 本地开发

工作台入口是 `workspace/index.html`，工作台 API、SQLite 迁移和隔离测试位于 `local/`，共用组件位于 `app/`。开发环境使用 Node.js 24 或更新版本、Python 3.12 或更新版本。运行 `npm test` 验证工作台；运行 `cd app`、`npm run check` 和 `npm test` 验证共用组件。隔离数据库由测试自行建立。

同事可直接编辑离线 HTML 提产品需求。生成交接材料的 Skill 位于 `skill/delivery-crm-offline-handoff/`。基准取自本仓库 `main`，交接材料包括新版离线 HTML 和需求变更对齐清单。

正式部署使用各环境单独保管的配置。项目管理员维护业务数据、上传原件、身份和密钥。
