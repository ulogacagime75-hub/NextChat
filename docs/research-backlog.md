# 技术来源与后续专项研究

本页记录可追溯来源与待研究问题。未来工作须另行授权，不改变阶段、不批准接入。本期只研究直接相关的移动阅读、恢复与滚动。

## 已参考的移动阅读实现

- [DeepSeek chat-demo 的 markdown.css](https://github.com/deepseek-ai/chat-demo/blob/cdf9617c5f265d58e0e1805635b2c10a3d41284d/src/components/markdown/markdown.css) 对应提交 `cdf9617c5f265d58e0e1805635b2c10a3d41284d`。[MIT 许可](https://github.com/deepseek-ai/chat-demo/blob/cdf9617c5f265d58e0e1805635b2c10a3d41284d/LICENSE)，Copyright (c) 2026 DeepSeek。核对了表格外层、显示公式各自使用原生横向溢出的做法和 KaTeX 依赖。演示仓库不能证明其他线上客户端使用相同代码。
- 仅借鉴交互思路。按本项目的 ReactMarkdown、KaTeX、代码高亮及原文分页 DOM 独立实现。增加表格滚动容器，公式保留自然宽度与无障碍内容，复制控件避开代码滚动区。没有移植外部源文件、资源、依赖、密钥处理或网络调用。回归覆盖正常排版及长文、横滑与纵滑、旋转、复制和窄屏溢出。复用范围变化须重审许可及维护状态。
- [Chrome 生命周期](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)与[键盘和可视视口](https://developer.chrome.com/blog/viewport-resize-behavior/)用于界定网页可执行范围。浏览器冻结期间不能依赖定时器，不能凭底色判断进程状态。保留既有账号门禁并按实际可视尺寸调整。

## 排队等待的四项研究

| 来源 | 待验证问题 |
| --- | --- |
| [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) 及 [branches.ts](https://github.com/deepseek-ai/chat-demo/blob/main/src/services/chat/branches.ts) | 消息树、历史编辑、重新生成、有效上下文路径、草稿、任务状态、移动交互。重点验证历史归档对非当前路径选中项的保留限制。以[本项目 V1.0](conversation-branches.md)为准，切回任何上层分支必须恢复各层选择，不能只记最近一条路径。 |
| [LibreChat](https://github.com/LibreChat-AI/LibreChat) | 独立消息级存储、父子关系、超长会话管理和上下文组织。 |
| [LobeHub](https://github.com/lobehub/lobehub) | PostgreSQL 消息级存储、索引、父子关系与大量消息的加载管理。 |
| [restic](https://github.com/restic/restic) | 加密分块、分层索引、数据复用、增量同步与多版本快照。 |

以上为研究入口，未作全面源码审查或复用决定。届时锁定版本、许可证、依赖与性能证据，独立评估本项目的账号边界、浏览器能力和移动端约束。

## 单会话快照的 8 MiB 限制

当前单会话云同步规范化 JSON 的上限和单块 256 KiB 是不同层次。下一步研究保留合理单块资源限制，解除整个会话依赖单一快照上限的约束。分别度量聊天记录存储、模型上下文长度、单次请求、单块和数据库总容量，不得相互替代。

1. 比较消息树共享前缀、消息级或稳定节点级存储、加密分块、分层清单、按需加载和增量同步。覆盖大量嵌套分支、完整历史快照恢复和非当前路径。
2. 设计旧记录无损迁移与可验证的回退，避免旧客户端读不全后覆盖新数据。验证多设备并发、重复提交、断点恢复、引用完整性和安全回收。活动分支及保留快照仍引用的数据均不能回收。
3. 隔离实验可用 8、32、64、128 MiB 合成样本，记录手机峰值内存、启动和切换延迟、流量、数据库容量与费用。样本规模不构成新的正式上限。先出评估与迁移演练方案，再决定是否升级协议或改库。
