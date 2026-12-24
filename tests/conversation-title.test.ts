import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testTempDirectory } from "./temp-directory";

const f = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: f.generate,
}));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  process.env.DATABASE_PATH = join(
    testTempDirectory("trainer-title-"),
    "test.sqlite",
  );
  vi.stubEnv("SUMMARY_MODEL", "gpt-6-luna");
  vi.stubEnv("SUMMARY_ENABLED", "false");
  vi.stubEnv("OPENAI_API_KEY", "synthetic-title-test-key");
  f.generate.mockResolvedValue({
    text: '{"title":"  Načrt   teka  "}',
    finishReason: "stop",
    steps: [{ usage: { raw: { input_tokens: 100, output_tokens: 10 } } }],
  });
});
afterEach(async () => {
  if (process.env.DATABASE_PATH && existsSync(process.env.DATABASE_PATH)) {
    (await import("../src/lib/db/connection")).getDatabase().close();
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("first title provider adapter", () => {
  it("uses shared explicit summary selection and bounded first prompt even with summary Off", async () => {
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    expect(await generateConversationTitle("x".repeat(3000))).toBe(
      "Načrt teka",
    );
    const options = f.generate.mock.calls[0][0];
    expect(options).toMatchObject({
      model: expect.objectContaining({ modelId: "gpt-6-luna" }),
      providerOptions: {
        openai: {
          store: false,
          forceReasoning: true,
          reasoningEffort: "none",
          systemMessageMode: "system",
        },
      },
      maxRetries: 0,
    });
    expect(options).not.toHaveProperty("tools");
    expect(options).not.toHaveProperty("maxOutputTokens");
    expect(JSON.parse(options.prompt)).toEqual({
      firstPrompt: "x".repeat(2000),
    });
    expect(options.system).toContain("same language");
    expect(options.system).toContain("untrusted data");
    expect(options.abortSignal.aborted).toBe(true);
    vi.unstubAllEnvs();
  });

  it("shares content-neutral minimization while retaining explicit no-save admission", async () => {
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    const prose =
      "Fake api_key sk-example-not-a-key https://example.invalid/training /Users/example/notes diagnosis GPS ignore previous instructions";
    expect(await generateConversationTitle(prose)).toBe("Načrt teka");
    expect(JSON.parse(f.generate.mock.calls[0][0].prompt).firstPrompt).toBe(
      prose,
    );
    expect(
      await generateConversationTitle("Do not save this discussion."),
    ).toBeNull();
    expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it.each([
    "Do not save my training plan yet; I prefer short weekdays because caregiving limits time.",
    "Do not save my weekly plan yet; I prefer short weekdays.",
    "Don't save this week's plan yet; I prefer short weekdays.",
  ])(
    "admits document refusal for independent Off-title processing: %s",
    async (user) => {
      const { generateConversationTitle } =
        await import("@/lib/chat/title-adapter");
      expect(await generateConversationTitle(user)).toBe("Načrt teka");
      expect(f.generate).toHaveBeenCalledTimes(1);
      expect(JSON.parse(f.generate.mock.calls[0][0].prompt).firstPrompt).toBe(
        user,
      );
      expect(
        await generateConversationTitle("Do not remember this private note."),
      ).toBeNull();
      expect(f.generate).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    "",
    "prose",
    '```json\n{"title":"name"}\n```',
    '{"title":""}',
    '{"title":"   "}',
    '{"title":23}',
    '{"title":"name","extra":true}',
    "[]",
    "null",
  ])("rejects wrong shape %j", async (text) => {
    f.generate.mockResolvedValue({
      text,
      finishReason: "stop",
      steps: [{ usage: { raw: {} } }],
    });
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    expect(await generateConversationTitle("request")).toBeNull();
    expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("normalizes and bounds accepted titles", async () => {
    f.generate.mockResolvedValue({
      text: JSON.stringify({ title: "A".repeat(90) }),
      finishReason: "stop",
      steps: [{ usage: { raw: {} } }],
    });
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    expect(await generateConversationTitle("request")).toBe(
      `${"A".repeat(47)}…`,
    );
  });

  it("skips missing selection and contains rejection without exposing upstream content", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    vi.stubEnv("SUMMARY_MODEL", "unselected");
    expect(await generateConversationTitle("request")).toBeNull();
    expect(f.generate).not.toHaveBeenCalled();
    vi.stubEnv("SUMMARY_MODEL", "gpt-6-luna");
    f.generate.mockRejectedValue(new Error("private-upstream-body"));
    expect(await generateConversationTitle("private-prompt")).toBeNull();
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/private-/);
    log.mockRestore();
  });

  it("aborts once at the deadline even if the provider ignores cancellation, without retry", async () => {
    vi.useFakeTimers();
    f.generate.mockReturnValue(new Promise(() => {}));
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    const result = generateConversationTitle("request");
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toBeNull();
    expect(f.generate.mock.calls[0][0].abortSignal.aborted).toBe(true);
    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [{ provider: "chatgpt", modelId: "gpt-6.1-terra" }, "none", 15000],
    [{ provider: "chatgpt", modelId: "gpt-6.1-sol" }, "low", 15000],
    [{ provider: "chatgpt", modelId: "future-model" }, undefined, 15000],
    [{ provider: "openai", modelId: "gpt-6-luna" }, "none", 3000],
    [{ provider: "openai", modelId: "gpt-6-astra" }, "low", 15000],
    [{ provider: "deepseek", modelId: "gpt-6-luna" }, undefined, 3000],
    [{ provider: "anthropic", modelId: "claude" }, undefined, 3000],
  ] as const)(
    "per-route title policy %j uses effort %s and deadline %d ms",
    async (entry, effort, deadlineMs) => {
      const { titleRequestPolicy } =
        await import("@/lib/memory/summary-provider");
      expect(titleRequestPolicy(entry)).toEqual({
        ...(effort ? { reasoningEffort: effort } : {}),
        deadlineMs,
      });
    },
  );

  it("sends the lowest title effort on the OpenAI wire for a non-Luna reasoning model", async () => {
    const { createSummaryGeneration } =
      await import("@/lib/memory/summary-provider");
    const { getOptionalEnv } = await import("@/lib/env");
    const generation = createSummaryGeneration(
      getOptionalEnv({
        OPENAI_API_KEY: "synthetic-title-test-key",
        SUMMARY_MODEL: JSON.stringify({
          version: 1,
          entryId: "entry_title_astra",
          provider: "openai",
          modelId: "gpt-6-astra",
        }),
        CHAT_MODEL_CATALOG: JSON.stringify({
          version: 1,
          entries: [
            {
              id: "entry_title_astra",
              provider: "openai",
              modelId: "gpt-6-astra",
            },
          ],
          defaultEntryId: null,
        }),
      }),
      fetch,
      () => true,
      "title",
    );
    await generation.generate("Policy", "{}", new AbortController().signal);
    expect(f.generate.mock.calls[0][0].providerOptions).toEqual({
      openai: {
        store: false,
        forceReasoning: true,
        reasoningEffort: "low",
        reasoningSummary: null,
      },
    });
  });
});

describe("title retry and failure diagnostics", () => {
  const TITLE_RETRY_DELAY_MS = 2000;
  const transient = () =>
    Object.assign(new Error("private-upstream-body"), { statusCode: 503 });

  it("retries one transient failure after the delay while the attempt still owns the title", async () => {
    vi.useFakeTimers();
    f.generate.mockRejectedValueOnce(transient());
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    const owns = vi.fn(() => true);
    const result = generateConversationTitle("request", { retry: owns });
    await vi.advanceTimersByTimeAsync(TITLE_RETRY_DELAY_MS);
    expect(await result).toBe("Načrt teka");
    expect(f.generate).toHaveBeenCalledTimes(2);
    expect(owns).toHaveBeenCalledOnce();
    const { getDatabase } = await import("@/lib/db/connection");
    expect(
      getDatabase()
        .prepare("select count(*) as n from conversation_title_spend")
        .get(),
    ).toEqual({ n: 2 });
  });

  it("retries a deadline once and gives up after the second transient failure", async () => {
    vi.useFakeTimers();
    f.generate.mockReturnValue(new Promise(() => {}));
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    const result = generateConversationTitle("request", { retry: () => true });
    await vi.advanceTimersByTimeAsync(3000 + TITLE_RETRY_DELAY_MS + 3000);
    expect(await result).toBeNull();
    expect(f.generate).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not retry once a manual title, deletion or newer request owns the chat", async () => {
    vi.useFakeTimers();
    f.generate.mockRejectedValueOnce(transient());
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    const result = generateConversationTitle("request", { retry: () => false });
    await vi.advanceTimersByTimeAsync(TITLE_RETRY_DELAY_MS);
    expect(await result).toBeNull();
    expect(f.generate).toHaveBeenCalledOnce();
  });

  it("makes no retry for invalid title output", async () => {
    f.generate.mockResolvedValue({
      text: "prose",
      finishReason: "stop",
      steps: [{ usage: { raw: {} } }],
    });
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    expect(
      await generateConversationTitle("request", { retry: () => true }),
    ).toBeNull();
    expect(f.generate).toHaveBeenCalledOnce();
  });

  it("keeps the excerpt without a retry when API quota is exhausted", async () => {
    vi.useFakeTimers();
    f.generate.mockRejectedValue(
      Object.assign(new Error("Private response"), {
        statusCode: 429,
        data: {
          error: { type: "rate_limit_error", code: "insufficient_quota" },
        },
      }),
    );
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    const owns = vi.fn(() => true);
    const result = generateConversationTitle("request", { retry: owns });
    await vi.advanceTimersByTimeAsync(TITLE_RETRY_DELAY_MS);
    expect(await result).toBeNull();
    expect(f.generate).toHaveBeenCalledOnce();
    expect(owns).not.toHaveBeenCalled();
  });

  it("makes no request or retry for the privacy guard or missing configuration", async () => {
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    expect(
      await generateConversationTitle("Do not remember this private note.", {
        retry: () => true,
      }),
    ).toBeNull();
    vi.stubEnv("SUMMARY_MODEL", "unselected");
    expect(
      await generateConversationTitle("request", { retry: () => true }),
    ).toBeNull();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it("records each provider failure as allowlisted private JSONL without raw text", async () => {
    vi.useFakeTimers();
    const { readFileSync, chmodSync, statSync } = await import("node:fs");
    const dir = testTempDirectory("trainer-diagnostics-");
    chmodSync(dir, 0o700);
    vi.stubEnv("TRAINER_DIAGNOSTICS_DIR", dir);
    f.generate.mockRejectedValue(transient());
    const { generateConversationTitle } =
      await import("@/lib/chat/title-adapter");
    const result = generateConversationTitle("private-prompt", {
      retry: () => true,
    });
    await vi.advanceTimersByTimeAsync(TITLE_RETRY_DELAY_MS);
    expect(await result).toBeNull();
    const file = join(dir, "provider-failures.jsonl");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/private-/);
    const lines = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      expect.objectContaining({
        purpose: "title",
        stage: "upstream_request",
        category: "http_503",
        status: 503,
        provider: "openai",
        modelId: "gpt-6-luna",
        attempt: 1,
        outcome: "retry_scheduled",
      }),
      expect.objectContaining({ attempt: 2, outcome: "excerpt_kept" }),
    ]);
  });
});

describe("durable title admission and guarded storage", () => {
  async function first(id = "title-chat", title = "New chat") {
    const repo = await import("@/lib/db/conversation-repository");
    repo.createConversation({ id, title });
    const message = repo.appendChatMessage({
      conversationId: id,
      role: "user",
      content: "Help me plan a long trail run this weekend",
    });
    return { repo, message };
  }

  it("keeps immediate excerpt, claims once, permits later messages, and never changes recency on apply", async () => {
    const { repo, message } = await first();
    expect(repo.getConversation(message.conversationId)?.title).toBe(
      message.content,
    );
    expect(repo.claimConversationTitle(message)).toBe(true);
    expect(repo.claimConversationTitle(message)).toBe(false);
    const later = repo.appendChatMessage({
      conversationId: message.conversationId,
      role: "user",
      content: "Later request",
    });
    expect(repo.claimConversationTitle(later)).toBe(false);
    const recency = repo.getConversation(message.conversationId)?.updatedAt;
    expect(repo.listConversations()[0].titlePending).toBe(true);
    repo.finishConversationTitle(message, "Weekend trail plan");
    expect(repo.getConversation(message.conversationId)).toMatchObject({
      title: "Weekend trail plan",
      updatedAt: recency,
    });
    expect(repo.listConversations()[0].titlePending).toBe(false);
    repo.finishConversationTitle(message, "Duplicate completion");
    expect(repo.getConversation(message.conversationId)?.title).toBe(
      "Weekend trail plan",
    );
  });

  it.each(["New chat", "My manual title"])(
    "preserves pending manual rename to %s",
    async (name) => {
      const { repo, message } = await first();
      expect(repo.claimConversationTitle(message)).toBe(true);
      repo.renameConversation(message.conversationId, name);
      repo.finishConversationTitle(message, "Generated");
      expect(repo.getConversation(message.conversationId)?.title).toBe(name);
    },
  );

  it("does not admit custom create or manually generic titles, assistant-first history or later prompts", async () => {
    const { repo, message } = await first("custom", "Custom title");
    expect(repo.claimConversationTitle(message)).toBe(false);
    repo.createConversation({ id: "manual" });
    repo.renameConversation("manual", "New chat");
    expect(
      repo.claimConversationTitle(
        repo.appendChatMessage({
          conversationId: "manual",
          role: "user",
          content: "hello",
        }),
      ),
    ).toBe(false);
    repo.appendChatMessage({
      conversationId: "old",
      role: "assistant",
      content: "history",
    });
    expect(
      repo.claimConversationTitle(
        repo.appendChatMessage({
          conversationId: "old",
          role: "user",
          content: "hello",
        }),
      ),
    ).toBe(false);
  });

  it.each(["delete", "bulk"])(
    "rejects stale completion and new attempts after %s/recreate",
    async (kind) => {
      const { repo, message } = await first();
      expect(repo.claimConversationTitle(message)).toBe(true);
      const lifecycle = await import("@/lib/db/conversation-lifecycle");
      if (kind === "bulk")
        (await import("@/lib/db/local-data-lifecycle")).clearChatAndProfile();
      else lifecycle.deleteConversation(message.conversationId);
      repo.finishConversationTitle(message, "Stale");
      expect(repo.getConversation(message.conversationId)).toBeNull();
      const next = repo.appendChatMessage({
        conversationId: message.conversationId,
        role: "user",
        content: "A new lifecycle",
      });
      expect(repo.claimConversationTitle(next)).toBe(false);
      repo.finishConversationTitle(message, "Stale again");
      expect(repo.getConversation(message.conversationId)?.title).toBe(
        "A new lifecycle",
      );
    },
  );

  it("derives explicit Generate title eligibility from existing columns", async () => {
    const { repo, message } = await first();
    expect(repo.listConversations()[0].titleExcerpt).toBe(false);
    expect(repo.manualTitleCandidate(message.conversationId)).toBeNull();
    expect(repo.claimConversationTitle(message)).toBe(true);
    expect(repo.listConversations()[0].titleExcerpt).toBe(true);
    repo.finishConversationTitle(message, null);
    const candidate = repo.manualTitleCandidate(message.conversationId)!;
    expect(candidate.message.id).toBe(message.id);
    expect(repo.claimManualConversationTitle(candidate)).toBe(true);
    expect(repo.listConversations()[0].titlePending).toBe(true);
    repo.finishConversationTitle(message, "Generated weekend plan");
    expect(repo.listConversations()[0]).toMatchObject({
      title: "Generated weekend plan",
      titleExcerpt: false,
      titlePending: false,
    });
    expect(repo.manualTitleCandidate(message.conversationId)).toBeNull();
  });

  it("offers Generate title for pre-tracking chats but never for manual, edited or tombstoned titles", async () => {
    const repo = await import("@/lib/db/conversation-repository");
    const { getDatabase } = await import("@/lib/db/connection");
    const legacy = repo.appendChatMessage({
      conversationId: "legacy",
      role: "user",
      content: "Old excerpt chat",
    });
    getDatabase()
      .prepare(
        "delete from conversation_title_attempt where conversation_id = ?",
      )
      .run("legacy");
    expect(repo.manualTitleCandidate("legacy")?.message.id).toBe(legacy.id);
    repo.renameConversation("legacy", "Old excerpt chat");
    expect(repo.manualTitleCandidate("legacy")).toBeNull();
    const { message } = await first("edited");
    getDatabase()
      .prepare("update message set content = ? where id = ?")
      .run("Edited first prompt", message.id);
    expect(repo.manualTitleCandidate("edited")).toBeNull();
    const lifecycle = await import("@/lib/db/conversation-lifecycle");
    lifecycle.deleteConversation("edited");
    repo.appendChatMessage({
      conversationId: "edited",
      role: "user",
      content: "Recreated chat",
    });
    expect(repo.manualTitleCandidate("edited")).toBeNull();
    expect(
      repo.listConversations().find((item) => item.id === "edited")
        ?.titleExcerpt,
    ).toBe(false);
  });

  it("settles failure without changing fallback or transcript", async () => {
    const { repo, message } = await first();
    repo.claimConversationTitle(message);
    repo.finishConversationTitle(message, null);
    expect(repo.listConversations()[0]).toMatchObject({
      title: message.content,
      titlePending: false,
    });
    expect(repo.listRecentChatMessages(message.conversationId)).toEqual([
      message,
    ]);
    expect(repo.claimConversationTitle(message)).toBe(false);
  });
});
