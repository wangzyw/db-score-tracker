# IIDX.DOG 结构与重构进度

## 代码从哪里看

OCR 拆分提交为 `888b972`，与 DBM ☆11 的合并点为 `840a50e`。要单独审查合并后的重构，可运行 `git diff 840a50e..refactor/project-structure`。

| 功能 | 入口 | 复用边界 |
| --- | --- | --- |
| 照片识别 | server/static/local-recognition.js | 每次识别建立独立的 frame，分数、时序和谱面读取器共用定位与调试参数。重试重新定位 |
| DBM ☆9、10、11 | server/static/tables/dbm.js | createDbmTable 每级创建一个实例，复用加载、筛选、导航、分页和渲染。代次与用户检查阻止过期响应写回 |
| DBR 与 DBM | server/static/app.js | matchChartLamp、matchChartAvail、matchChartSearchText、sortTierCharts、computeDynamicStats 共用。各模式保留自己的分组与展示 |
| OBS 识别 | obs-plugin/、server/static/obs-dock.html | 原生插件与浏览器 Dock 在本地识别，通过 /api/scores 推分 |
| 成绩录入 | core_engine/score_input.py | judgment_fields 从照片和直播提交中统一选取九项判定数据 |
| 最佳成绩 | core_engine/score_upsert.py | upsert_best_score 保留既有合并规则。手动点灯继续使用独立覆盖记录 |
| 服务端测试 | tests/server_fixture.py | isolated_server 创建临时数据库、上传目录与测试客户端 |

## 修改时要保留的行为

- Web 与 OBS Dock 共用 lamp-rules.js 和照片识别脚本，保持加载顺序与资源版本一致。Dock 仍使用直播专用的 obs-gauge-fallback.js。
- result-layout 与 result-gauge 负责方向和血条。result-score 和 result-timing 复用 result-digits 与 result-geometry。battle-option、result-lamp 和 result-chart 分别读选项、通关灯和谱面。
- 修改 DBM 时在 app.js 装配依赖，在 tables/dbm.js 维护交互。index.html 的控件通过 data-dbm 绑定。用户切换时调用 invalidate，保留各级独立的筛选和折叠状态。
- API 保留鉴权与原始请求中的 A-SCR 证据。零判定与缺失值分开，来源、默认灯和镜像选项由对应入口决定。

## 验证

在已安装项目依赖和 Playwright Chromium 的环境执行以下命令。照片回归需要 [私有样本与 OCR 资源](../tests/WEB_OCR_REGRESSION.md)，不要提交原图、个人路径软链接或发布包。

```bash
python3 -m unittest -v tests.test_web_recognition
python3 -m unittest -v tests.test_dbm_tables tests.test_obs_routes tests.test_ocr_feedback
python3 -m unittest -v tests.test_score_input tests.test_dbm_no_ascr tests.test_chart_votes
python3 -m unittest discover -v
```

## 已移除的 Python 识别入口

旧识别实现最后保留在提交 `29172b5`。以下入口已删除，升级时需停用依赖这些入口的外部脚本。

| 已移除 | 当前做法 |
| --- | --- |
| /api/live/*、/api/obs/status、/api/obs/source | 原生插件在 OBS 内运行，浏览器 Dock 直连 OBS WebSocket。没有服务端事件轮询 |
| /api/video/* | 不再提供服务端 VOD 扫描。单张结算图可在网页识别 |
| /obs-overlay、obs_overlay.html、yt_player.html | 原生插件仍支持选曲叠加层，旧直播页面已下线 |
| /api/obs-plugin/download | 使用原生插件安装包或 /obs-dock |

本次不修改数据库结构。保留历史直播成绩、用户令牌、OCR 反馈以及 Python 判灯规则的跨端一致性测试。

## 后续建议

1. 将 server/main.py 中的表查询、分层统计和缓存分开。先固定 DBR 和 DBM 的响应、用户隔离、gzip 与写入失效用例，再移动 SQL。
2. 将数据库路径、上传目录和初始化过程移入应用工厂，替换测试中复制 main.py 的方式。保留 start_server.sh 与静态文件路由顺序。
3. 为 canonical_lamp 和 lamp_rank 的别名差异补测试，例如 FULLCOMBO。将改变历史灯名解释的修改与文件移动分开审查。
4. 逐步将浏览器全局模块迁移为显式导入。每次同步验证主页面和 OBS Dock，保留两端不同的血条适配逻辑。
