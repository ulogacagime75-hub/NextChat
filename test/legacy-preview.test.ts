/** @jest-environment node */
import { inspectLegacyBackup } from "../app/account/legacy-preview";
const sessions = [
  {
    topic: "测试标题",
    id: "private",
    cloud: { key: "private" },
    mask: { apiKey: "private" },
    messages: [
      { role: "system", content: "private" },
      {
        role: "user",
        id: "private",
        date: "today",
        content: [
          { type: "text", text: "保留原文" },
          { type: "image_url", image_url: { url: "private" } },
        ],
      },
      { role: "assistant", content: "回复", tools: ["private"] },
    ],
  },
];
test.each([{ sessions }, { state: { sessions }, version: 3.3 }])(
  "old JSON yields an unassigned text preview only",
  (store) => {
    const source = JSON.stringify({
      "chat-next-web-store": store,
      "access-control": { apiKey: "private" },
      "app-config": { password: "private" },
    });
    const result = inspectLegacyBackup(source);
    expect(result[0].messages.map((m) => m.content)).toEqual([
      "保留原文",
      "回复",
    ]);
    expect(JSON.stringify(result)).not.toContain("private");
    expect(result[0].hasAttachments).toBe(true);
    expect(result[0].omitted).toBe(1);
    expect(global.fetch).not.toHaveBeenCalled();
  },
);
test.each(["", "{}", '{"chat-next-web-store":{"sessions":[{}]}}'])(
  "invalid inputs do not become an empty overwrite",
  (raw) => {
    expect(() => inspectLegacyBackup(raw)).toThrow();
  },
);
