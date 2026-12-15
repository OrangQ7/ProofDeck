export interface DocEnvelope {
  ref: {
    kind: "everroom-doc" | "reality-event" | "visual-event" | "mail" | "file" | "cloud-doc" | "calendar-event" | "todo" | "connector-record";
    /** 对应资料表的主键。 */
    id: string;
    /** 幂等与去重依据（documents.version / reality_events.resultVersion 等）。 */
    version: number;
  };
  title: string;
  /** 各源自负责转 markdown（everroom-doc → Tiptap 导出；reality-event → transcript+insights 组装）。 */
  markdown: string;
  /** 业务时间（会议/邮件发生时间），≠ 入库时间，⑤ 卷宗展示用。 */
  occurredAt?: string;
  entrySignals?: {
    sourceTag?: string;
    threadId?: string;
    filenamePrefix?: string;
    creatorId?: string;
    /** 日历级粒度：同步 scope 的 providerScopeId（如 name@example.com 或假日日历地址）——规则可只匹配连接里的某个日历。 */
    calendarId?: string;
    /** 清单级粒度（待办域）：provider 的任务清单 id——规则可只匹配某个清单的待办。 */
    listId?: string;
  };
}
