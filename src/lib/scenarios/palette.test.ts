import { describe, expect, it, vi } from "vitest";

// The palette's commands over the library (ADR 0093): built from the items,
// capped at fifty — and choosing one only picks: nothing runs.

import { libraryRecipe, libraryPlaybook } from "./recipelib";
import { MAX_PALETTE_ITEMS, libraryCommands } from "./palette";

const readYaml = { value: [{ name: "Web", hosts: "all" }], error: null };

describe("libraryCommands", () => {
  it("one command a recipe or a playbook: the name, the kind and the file, the description folded in — choosing picks and runs nothing", () => {
    const recipe = libraryRecipe("own", "restart-nginx.sh", "/data/scripts", "/data/scripts/restart-nginx.sh", "# vterm:\n#   name: Restart nginx\n#   description: Restarts it\n");
    const book = libraryPlaybook("own", "web.yml", "/data/scripts", "/data/scripts/web.yml", "# Serves\n- name: Web\n  hosts: all\n", readYaml)!;
    const onpick = vi.fn();
    const commands = libraryCommands([recipe, book], (r) => (r.kind === "recipe" ? "recipe" : "playbook"), onpick, "Scenarios");
    expect(commands).toEqual([
      expect.objectContaining({ id: "scn:/data/scripts/restart-nginx.sh", title: "Restart nginx", subtitle: "recipe · restart-nginx.sh", icon: "script", group: "Scenarios", keywords: expect.stringContaining("Restarts it") }),
      expect.objectContaining({ id: "scn:/data/scripts/web.yml", title: "Web", subtitle: "playbook · web.yml", icon: "gearPlay", keywords: expect.stringContaining("/data/scripts") }),
    ]);
    commands[0].run();
    expect(onpick).toHaveBeenCalledWith("/data/scripts/restart-nginx.sh");
    expect(onpick).toHaveBeenCalledTimes(1);
  });

  it("at most fifty items", () => {
    const many = Array.from({ length: 60 }, (_, i) => libraryRecipe("own", `r${i}.sh`, "/d", `/d/r${i}.sh`, `# vterm:\n#   name: R${i}\n`));
    expect(libraryCommands(many, () => "recipe", () => {}, "G")).toHaveLength(MAX_PALETTE_ITEMS);
  });
});
