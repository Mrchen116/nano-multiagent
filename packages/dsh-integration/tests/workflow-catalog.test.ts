import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { WorkflowCatalog } from "../src/workflow/catalog.js";
it("uses Agent Home definitions, preserves structured args source, and enforces save symlink boundaries", async () => {
  const home = await mkdtemp(join(tmpdir(), "nano-workflow-catalog-"));
  try {
    const agentHomeA = join(home, "agents", "alpha"),
      agentHomeB = join(home, "agents", "beta"),
      owner = join(home, "owner");
    await mkdir(agentHomeA, { recursive: true });
    await mkdir(agentHomeB, { recursive: true });
    const meta = { name: "reusable", description: "test" };
    await new WorkflowCatalog(agentHomeA, owner).save(
      meta,
      "return args;",
      "personal",
    );
    await new WorkflowCatalog(agentHomeA, owner).save(
      meta,
      "return {root:args};",
      "project",
    );
    const catalog = new WorkflowCatalog(agentHomeB, owner);
    await catalog.save(meta, "return {nearest:args};", "project");
    expect((await catalog.resolve("reusable")).script).toContain("nearest");
    expect((await catalog.resolve("deep-research")).scope).toBe("builtin");
    const namespaced = new WorkflowCatalog(agentHomeB, owner, [
      { name: "plugin", path: join(agentHomeA, "workflows") },
    ]);
    expect((await namespaced.resolve("plugin:reusable")).script).toContain(
      "root:args",
    );
    const target = join(agentHomeB, "workflows", "reusable.js");
    await rm(target);
    await symlink(
      join(agentHomeA, "workflows", "reusable.js"),
      target,
    );
    await expect(catalog.save(meta, "return 1;", "project")).rejects.toThrow(
      "symlink",
    );
    const shared = join(home, "shared");
    await mkdir(shared);
    await rm(owner, { recursive: true });
    await symlink(shared, owner);
    expect(
      (await catalog.save(meta, "return 2;", "personal")).script,
    ).toContain("return 2");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
