# Meshy

Serves the mesh and motion routes. Unit: Meshy credits. The neutral procedure is [providers.md](../providers.md); this page holds what is true of Meshy only. Model ids, limits and prices are dated observations: read the live help before building on one.

## Reach

- **CLI (preferred):** the official `meshy` command, 1.1.1 or a later 1.x, with the `meshy-cli` and `meshy-3d-generation` skills. Follow Meshy's [installation guide](https://raw.githubusercontent.com/meshy-dev/meshy-3d-agent/main/INSTALL.md): `meshy --version`, then `npm install -g meshy-cli@1` when it prints a 0.x or a 1.x before 1.1.1 (or nothing), then install the skills at user scope for the harness in use, for example `npx -y skills add meshy-dev/meshy-cli --skill meshy-cli -g -y -a claude-code` and `npx -y skills add meshy-dev/meshy-3d-agent --skill meshy-3d-generation -g -y -a claude-code`. Meshy's 1.x skills update an older CLI to the newest 1.x on first use, so the CLI and the skills move together. CLI 0.8 calls API v1, which stops working on 2027-03-15. Read the skills' references and the CLI's own help (`meshy <command> --help`, `meshy schema <command>`) for flags.
- **MCP (optional):** Meshy's hosted server, `https://mcp.meshy.ai/mcp` (`https://mcp.meshy.cn/mcp` in China), added to the harness's MCP configuration. It signs in with the Meshy account (OAuth) or an API key the person supplies through their own secret handling, never in a command, a JSON file or the conversation. It has no dry run, so a job through it is priced from the published table, and it cannot save files locally: download with the CLI. The local `@meshy-ai/meshy-mcp-server` package stops working on 2027-03-15; replace it with the hosted server.

## Billing (checked 2026-11-11)

- The CLI calls Meshy's API and draws on the same credit balance as the web app at API rates; the sources show no CLI surcharge and no separate CLI balance ([API cost FAQ](https://help.meshy.ai/en/articles/16815622-how-many-credits-does-each-meshy-api-task-cost)).
- Creating tasks needs the Pro plan or above. A Free account can sign in but cannot generate, and buying credits on Free does not unlock the API.
- Free retries are a web-app benefit ([plans](https://www.meshy.ai/pricing)); do not assume them for CLI jobs.
- Prices per operation: [API price table](https://docs.meshy.ai/en/api/pricing). Sign-in, status and balance calls create no task.

Tell the person these points before they sign in.

## Sign-in

Check first: `meshy auth status --format json --no-update-check` (it reads only and never refreshes a login). When sign-in is missing, run `meshy auth login --no-update-check` with `MESHY_CLI_NO_BROWSER=1`: it prints a link and a code on standard error and waits, about 10 minutes, until the person approves the code in any browser. Run it where its standard error can be read while it waits (a background or persistent terminal on a host that must end its turn), give the person the link and code, and let it finish. CLI 1.x has no separate start and finish steps for sign-in.

The person may be shown the code and link on a local surface. Tokens and the code-bearing link stay local and out of notifications, screenshots and files. When the host cannot show the instruction privately, the person runs `meshy auth login` in their own terminal and leaves it open until the browser confirms.

Verified when `meshy auth status` and `meshy balance get --format json --no-update-check` both succeed. A balance is neither a quote nor proof of plan access.

## Pricing a job

`meshy make ... --dry-run` returns an estimate (`--price-source "make --dry-run"`, no `--quote`). The real charge comes from the finished task.

## Mesh generation

CLI 1.x flags are the API v2 field names, and a create sends only the flags given: API defaults apply to the rest.

- Multi-image generation takes 1 to 4 images; the first is the front view and the order of the rest does not matter. With `meshy-7.5` (or `latest`) the others may include top and bottom views.
- Multi-image generation has no Smart Topology. Its remesh option is `--topology triangle` (default) or `quad` with `--target-polycount`.
- Smart Topology exists for one image (and text) and outputs triangles only: `--ai-model meshy-t2.5` takes `--target-polycount` 100 to 30,000 (default 15,000), `meshy-t2` 100 to 15,000. Meshy recommends it for assets with a face budget instead of remeshing a dense mesh down. That advice favours single-view; put the trade-off to the person as the neutral mesh-input rule says.
- A quad setting does not prove exported quads or usable edge flow.
- Remesh: 100 to 300,000 faces. UV unwrap: GLB input of at most 40,000 faces; it triangulates quads and returns an untextured model with new UVs. Retexture handles existing UVs with `--uv-mode`: `auto` (default) keeps usable ones, `preserve` keeps them or fails, `regenerate` makes new ones.
- A textured image-to-3d, multi-image-to-3d, text-to-3d or retexture task needs `--texture-model`; without it the API refuses the request. `meshy-n1` gives a 2k base colour from the input image alone (no texture prompt, no PBR maps), `meshy-7` up to 8k with PBR maps on request. PBR maps (`--enable-pbr`) and resolutions above 2k (`--texture-resolution`) are asked for, never default. A texture prompt and texture images are exclusive.
- Leaving out `--target-formats` returns a GLB only on image-to-3d, multi-image-to-3d, retexture and remesh; ask for others (`--target-formats glb,fbx`) when the route needs them. The finished task reports its `face_count`.
- `latest` moves; pin the model. `meshy-7.5` and `meshy-7.1` are the current geometry models; `meshy-7` stays valid as a texture model. `lowpoly` is deprecated in favour of Smart Topology ([deprecations](https://docs.meshy.ai/api/deprecations.md)).
- `meshy inspect model <file>` measures a local model (size, faces, textures, rig, clips) offline and free.

## Rigging

- Input: a textured GLB of a humanoid (`--animation-type biped`, the default) or a four-legged animal (`quadruped`), at most 380,000 triangles, face toward +Z, as `--model-url` (a local path works) or `--input-task-id` of a finished generation, remesh, retexture, convert or resize task. A quadruped comes back with walk and run clips; jam-3d-rig itself binds humanoids only.
- `--skeleton-template` picks the biped skeleton: on API v2, which CLI 1.x calls, the default is `mixamo` (it was `meshyrig` on v1). `meshyrig` is Meshy's own 24 bones in centimetres; `mixamo`, `ue5_mannequin` and the others come in metres with that skeleton's bone names. `--include-fingers` adds finger bones. A quadruped refuses both with a 400.
- Read the bone names in the returned file before choosing a landmark table: `meshyrig` reads through jam-3d-rig's `left-right-camelcase.json`, `mixamo` through `left-right-camelcase-spine-from-hips.json` (with `--strip-prefix` when every name carries a namespace), `ue5_mannequin` through the Unreal adapter's `mannequin` skeleton profile.

## Motion (checked 2026-11-20)

From the API docs ([rigging](https://docs.meshy.ai/api/rigging.md), [animation](https://docs.meshy.ai/api/animation.md), [animation library](https://docs.meshy.ai/api/animation-library.md), [text to motion](https://docs.meshy.ai/api/text-to-motion.md), [pricing](https://docs.meshy.ai/api/pricing.md), changelog up to 2026-11-18). The CLI has `rigging create`, `animations create`, `animations library list` and `text-to-motion create`.

- **Clips play only on a rig Meshy builds.** The animation call takes a Meshy rigging task, never a skeleton the person already has. Rigging takes a textured GLB facing +Z, at most 380,000 triangles, of a humanoid or a four-legged animal (`animation_type` `biped` or `quadruped`).
- **Output skeleton.** For bipeds `skeleton_template` builds one of `mixamo` (the v2 default), `meshyrig` (24 bones in centimetres; joint names not published, fingers use Mixamo names), `ue5_mannequin`, `unity_humanoid`, `max_biped`, `maya_human_ik`, `blender_rigify_basic_human`, `cc5_hd_neutral_base`, `daz_genesis9`, in metres; a model Meshy cannot rig on that skeleton fails the task. When the project rig is one of these, the clip may need no retargeting; otherwise retargeting brings it onto the project rig.
- **Library.** One to ten clips per request (`--action-ids` on `animations create`), returned as one file with one clip per action, GLB and FBX, at 24, 25, 30 or 60 fps (default 30). The catalog lists the clip ids and costs no credits; it held about 650 biped and 130 quadruped clips on 2026-11-20, and retired ids disappear. Native frame rate and any in-place switch are not documented.
- **Text.** A prompt of up to 400 characters and a `--duration` of 2 to 10 s in 0.5 s steps. `--mode prime` (the default) returns FBX, `swift` BVH. `prime` is refused (400 `model_not_available`) from the European Union, the United Kingdom and South Korea, also when `--mode` is left out: send `--mode swift` there. The clip needs no character model; its skeleton is not documented. Only a biped rig plays it, through `animations create` with its motion task id within 3 days.
- **Landmark map.** The descriptor has no `rig.landmarks`, because no joint list is published: before retargeting, write a map of the skeleton in the downloaded clip, as [providers.md](../providers.md#motion) says.
- **Prices (API, in credits):** rigging 5, animation 3 per action, text 10 (`prime`) or 3 (`swift`). Charged when the task is created.
- **Output rights** ([terms](https://www.meshy.ai/terms-of-use), updated 2026-09-19): on a paid plan the customer owns the output; on Free, Meshy owns it and licenses it under CC BY 4.0. Outputs may not be used to train models competitive with Meshy, and non-Enterprise inputs and outputs may be used to improve Meshy's services.

## Job custody

- Credits are charged when the task is created; only a failed task is refunded.
- A client timeout or a dropped connection does not cancel a task, and the API has no idempotency key. The CLI keeps a local journal: give each create an `--operation-id`, and the CLI never sends a create again when its outcome is unknown (`submission_unknown`, exit 10). After a lost create response, keep the job `lost` and read `meshy operations show <id>`: an accepted record names the task. When it stays unknown, page through `meshy tasks list` past its start time and match operation, inputs and time, then resolve the record as `meshy operations --help` says. One partial page without it is not proof of absence. An HTTP 4xx means no task was created.
- A task can return from in-progress to pending under the same id.
- Only a pending task can be cancelled and refunded (`meshy tasks delete <id>`, which cannot be undone); an in-progress one cannot.
- Outputs are kept 3 days outside the Enterprise plan and download links expire: download at once (`meshy download <id> -o <dir>`).

Sources: [task lifecycle](https://docs.meshy.ai/en/api/task-lifecycle), [asset retention](https://docs.meshy.ai/en/api/asset-retention), [llms.txt](https://docs.meshy.ai/llms.txt). Researched 2026-11-10; models, texturing and rigging re-read 2026-11-20. Moved to CLI 1.x on 2026-12-16 from CLI 1.1.1 help, its [upgrade notes](https://github.com/meshy-dev/meshy-cli/blob/main/docs/upgrading.md) and the [v2 API schema](https://docs.meshy.ai/api/v2/openapi.json); a signed-in `meshy balance get` confirmed the balance fields. Nothing here was confirmed by a paid generation.
