# Local HTTP route reference

Status: Stable  
Scope: `@carbonenginejs/tools-core/proxy`  
Audience: Local service and browser integrators  
Summary: Lists the implemented exact-build query, resource, and generated-library route families.

## Build references

**`latest` resolves two independently published facets:**

| Facet | What it is | Serves |
| --- | --- | --- |
| `resources` | the client build the target reports; the file index is keyed by it | `res`, `app`, `resources`, `sof`, `audio`, `resfiles`, `billboards`, `cubes`, `nebulas` |
| `sde` | the newest SDE, published on its own schedule | `sde`, `icons`, `map`, `skin`, `skinr`, `weapons`, `dogma`, `industry`, `fitting`, `skills` |

The SDE normally trails the client build after patches. `/<target>/<ref>/build`
reports both; `build` remains equal to `builds.resources` for compatibility:

```json
{
  "buildRef": "latest",
  "build": "<resource-build>",
  "builds": { "resources": "<resource-build>", "sde": "<sde-build>" }
}
```

Resolve once and retain the exact facet numbers: exact builds are immutable and
cacheable; `latest` moves. Do not interchange facet numbers accidentally—the
service cannot distinguish them. An SDE number on a resource route acquires a
second cold client index, `data.black` and SOF catalog; a client number on an
SDE route may request an unpublished SDE. There is no alias collapsing both
facets into one number; future facets extend `builds`.

### How the pair is chosen

**The paired SDE is never newer than the resource build:** `builds.sde` is
clamped to `builds.resources`. An older SDE may omit items; a newer one can
name types whose resources do not yet exist, causing misleading model 404s.

A pinned build can be sent to both facets. An SDE request means “at or below this
build”: a build that is neither prepared nor published falls back to the newest
prepared SDE at or below it. `builds.sde` names the build that answers, and
`sdeReason` is `"newest-prepared-fallback"` when it is not the one asked for.
SDE releases are less frequent than client releases, so this fallback is routine.

Neither side can enumerate existing build numbers. Passing a ceiling to the
repository replaces a search for the next known build. An SDE build may never
have shipped a public resource index; the two build sets need not coincide.

### Which facet to pin

- **Resources only** (stored DNA, bytes, SOF catalogs): use `builds.resources`;
  SDE freshness is irrelevant.
- **SDE only** (a lookup with no rendering): ask the `sde` route directly. It
  resolves independently and may lead the client build because no pair is used.
- **SDE followed by rendering**: pin `builds.sde` for both. Newer resources
  cannot make an older SDE answer fresher. If that build has no resource index,
  fall forward to `builds.resources`: later resources are a superset, and this
  is the only later build available by name, since builds cannot be enumerated.

`builds.sde` is `null` only if no SDE service is configured, or its channel is
unreachable with no prepared fallback. The resource facet is still reported.

## Target and resource routes

```text
GET /targets
GET /eve/latest/build
GET /eve/<exact-build>/res/<path>
GET /eve/<build>/res/resfiles
GET /eve/<build>/resfiles
GET /eve/metadata
GET /serenity/<exact-build>/app/<path>
GET /eve/<build>/<topic>[/<path>]
GET /eve/<build>/resources[/<path>]
GET /eve/<build>/resource[/<path>]
```

Overlay files are ours, not CCP's: translated shaders and other prepared files, served
under ordinary `res:/` paths ([cache and overlays](../concepts/cache-and-overlays.md)).
A response that comes from an overlay carries `X-Carbon-Overlay`, naming the overlay,
and `X-Carbon-Storage-Kind`.

When the CDN refuses a download, the route answers `502` and `error` ends with the CDN's status, such as `: 403`.
When the CDN does not have the file, the route answers `404`.

**A target is the address.** `provider`, `game` and `client` are things a target
*has*: who controls the data, what groups it, and what produces a build number.

### Payloads addressed by their contents

```text
GET /resfiles/<shard>/<path-fnv1>_<content-md5>[.<backend>]
GET /appfiles/<shard>/<path-fnv1>_<content-md5>[.<backend>]
```

No target and no build, because the name is the bytes: every target shares one
file and none of them can clash. This is the only route that can honestly answer
`public, max-age=31536000, immutable` — every other resource URL names a position
in a build, and a position's contents change. `/eve/latest/…` means something
different after each patch, so it can only ever be given a short life and a
revalidation.

Both names resolve to the same tree, because on disk there is one: the two say
where bytes were *acquired* from — `resources.eveonline` and
`binaries.eveonline` in CCP's older terms — which is a question for the code that
downloads, not for the code that serves what is already stored.

A shard that does not match the address it contains is a 404, or one payload
would be reachable at 256 URLs and each would cache separately.

**A miss is downloaded when an open index knows the address.** Each composed
index the service has already opened (a build some request has loaded) is asked
in turn; the first that holds the address fetches it through the same path read
as `/<target>/<build>/resources/`, which validates and stores it, and it is
served from the store. No index is opened for a miss, and an address no open
index knows is a 404.

### Redirecting to the address

Started with `--addressed-redirects`, a resource request answers `302` to its
content address instead of returning bytes:

```text
GET /eve/latest/resources/dx9/model/…/mf4_t1.gr2
  -> 302  Location: /resfiles/00/00d403a1f3275f4c_5d5ba3384acf18dd6d3fffc999a75f3b
```

The redirect carries the short cache life the build-shaped URL always had; the
payload behind it is immutable. Since most payloads do not change between builds,
a caller that already holds one does not fetch it again — which is what makes
`latest` cheap rather than wasteful, where before a 2 MB model was re-fetched on
a schedule unrelated to whether it had changed.

The bytes are acquired *before* the redirect is issued, so the addressed route
cannot be sent a caller it will 404.

It is off by default: a redirect is only free once everything in front of this
service forwards `/resfiles/`. A site proxying `/eve/` alone would send callers
to its own 404 — or worse, to its `index.html`. The address is advertised as
`x-carbon-resfile` on every resource response regardless, so a caller can adopt
it without the redirect being on.

### Resource byte ranges

Raw file GETs under `res`, `app` and `resources`, and stored
`/resfiles/` and `/appfiles/` payloads, accept one byte range. Successful file
responses advertise `Accept-Ranges: bytes`. For a 1024-byte resource:

| Request header | Status | Content-Range | Content-Length |
| --- | --- | --- | --- |
| `Range: bytes=0-147` | `206` | `bytes 0-147/1024` | `148` |
| `Range: bytes=1000-` | `206` | `bytes 1000-1023/1024` | `24` |
| `Range: bytes=-24` | `206` | `bytes 1000-1023/1024` | `24` |

An end beyond the payload is clamped to its final byte; an oversized suffix
selects the entire payload with `206`. Malformed, multiple or unsatisfiable
byte ranges return the usual JSON error with `416` and
`Content-Range: bytes */<full-length>`. Empty payloads have no satisfiable byte
range. Unknown range units are ignored. An ordinary GET returns the complete
payload with `200`, its full `Content-Length`, and no `Content-Range`.

ETags, cache policy, content type and resource provenance headers remain those
of the complete representation. A matching `If-None-Match` returns `304`
before range evaluation. `If-Range` permits a partial response only for an
exact strong ETag match; a weak, stale or date validator falls back to the
whole `200` response. These routes do not publish a reliable `Last-Modified`
timestamp. Browser preflight permits `If-Range` and `Range`; ETag and range
response headers are exposed through CORS.

With addressed redirects enabled, a request carrying `Range` redirects to the
raw address even when it accepts gzip. Redirects vary on `Accept-Encoding` and
`Range`. Explicit `.gz` addresses still select the gzip representation: byte
offsets and total length refer to the **compressed** bytes, with its distinct
ETag and `Content-Encoding: gzip`. Use the raw address to inspect DDS headers;
a fragment of gzip is generally not independently decodable. This follows
[HTTP byte-range semantics](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.1.2).

Stored-address HEAD requests ignore Range and return the full length without
a body. Build-shaped resource routes remain GET-only. Directory/catalog JSON,
singular `/resource/` metadata and `?format=json` responses do not apply ranges.
Existing route failures and conditional responses take precedence over range
processing.

Ranges bound the HTTP response, not acquisition or cache I/O. The current
index/cache sources expose whole payloads, so a cold-cache acquisition still
downloads the complete file for size and checksum validation; cache hits still
read/decompress the complete stored payload. Partial bytes are never installed
as a validated cache entry.

### Describing a target

`/<target>/metadata` answers what a target is, and which build each of its
clients is currently on:

```json
{
  "target": "serenity",
  "provider": "serenity",
  "game": "Eve",
  "clients": [ { "id": "serenity", "token": "SERENITY", "build": "<resource-build>", "error": null } ]
}
```

Unknown targets return `404`. `clients` is always an array, even for
single-client providers (`serenity` and `infinity`).
A client that fails to resolve carries its own `error` and `null` build rather
than failing the whole request, so other clients remain inspectable.

Client names select build numbers; downstream requests and stored artifacts
must use the resolved number. Like `latest`, a client name changes meaning
over time and is not a reproducible cache identity.

An `app` or `res` topic without a path returns the exact resource URL template.
With a path it returns checksum-validated indexed bytes. `?format=json` on a
`.black` resource returns public payload JSON; other extensions return `415`.
A `.black` file the runtime cannot read, such as one naming a class it does not register, returns `422` with
the reader's message.

The `/<target>/<build>/resources/` subtree is the EVE `res:/` HTTP root. A file
returns bytes and a directory returns its immediate `{ name, path, type }`
children. `/res/resfiles` and `/resfiles` remain compatibility endpoints for
legacy clients; new consumers should use directory and specialized answers.

## Audio media routes

```text
GET  /eve/<build>/audio/id/<mediaID>
HEAD /eve/<build>/audio/id/<mediaID>
GET  /eve/<build>/audio/path/<encoded-audio-path>
HEAD /eve/<build>/audio/path/<encoded-audio-path>
GET  /eve/<build>/audio/library
HEAD /eve/<build>/audio/library
```

The library route returns the prepared exact-build audio library document as
canonical JSON (`library.json` is an accepted alias spelling). It answers with
a weak ETag derived from the document's `generatedAt` and honors
`If-None-Match` with `304`. Serving the document is one of the three sourcing
paths for generated artifacts: clients may equally build it themselves or read
a locally published copy.

Audio routes answer from the prepared exact-build audio library; a missing
library is built automatically from the build's own indexed inputs on its
first request (`--no-audio-auto-prepare` disables this). The repository passes
its validated index/cache source into the runtime audio raw-resource builder and
stores `library.GetData()`; the HTTP layer does not implement a second join.

The ID route resolves one canonical positive decimal media ID through the
prepared exact-build audio library. Compatible prepared/converted media wins
by default, followed by loose discrete media and then an embedded bank member.
`Accept` overrides that source order and `Accept-Language` influences localized
source selection. A requested language with no matching or neutral source
returns `406`; successful localized answers report the selected tag through
`Content-Language`. Unknown representations remain `application/octet-stream`.

The path route performs one case-insensitive exact reverse lookup against
registered library paths. Encode the complete canonical path as one URL-path
value, for example:

```js
const path = encodeURIComponent("res:/audio/media/123.wem");
const response = await fetch(`${baseUrl}/eve/123456/audio/path/${path}`);
```

It never accepts an arbitrary filesystem path, storage key, or remote URL.
When the selected ID is embedded in a bank, the ID response contains only that
member window; the exact bank remains separately available only through its
registered path.

Both route families accept one standard `Range: bytes=...` header. ID ranges
are relative to the logical sample, while path ranges are relative to the
exact file. Successful ranges return `206`, `Content-Range`, and
`Accept-Ranges: bytes`; invalid or multiple ranges return `416`.

### Optional neutral music routes

```text
GET  /eve/<build>/audio/music
HEAD /eve/<build>/audio/music
GET  /eve/<build>/audio/music/library
HEAD /eve/<build>/audio/music/library
GET  /eve/<build>/audio/music/playlists/<playlistID>
HEAD /eve/<build>/audio/music/playlists/<playlistID>
GET  /eve/<build>/audio/music/playlists/<playlistID>/songs/<songID>
HEAD /eve/<build>/audio/music/playlists/<playlistID>/songs/<songID>
```

The root returns music-library identity plus playlist IDs, names, authors,
versions, total song counts, currently available song counts, and playlist
URLs. A playlist response returns its songs with absolute service URLs and an
`available` flag. A missing local song therefore stays visible as unavailable
without advertising a successful playback endpoint.

The `/library` response is a directly installable
`carbonenginejs.musicLibrary` document. Its absolute song URLs point at the
service, pin the resolved exact build even when the request used a friendly
build reference, and currently unavailable songs are omitted.

Song `GET` and `HEAD` are restricted to members of the configured,
catalog validated by the runtime audio layer. The route never accepts an arbitrary
filesystem path. Successful song responses expose playlist/song IDs, media
type, byte length, ETag, and standard single-range support.

The command-line service enables these endpoints only when both
`--music-library <catalog.json>` and `--music-directory <root>` are supplied.
Under the directory, an explicit safe relative song `path` wins; otherwise
the service looks for `<playlistID>/<songID>.<extension>`.

## Derived resource answers

```text
GET  /eve/<build>/billboards
GET  /eve/<build>/nebulas
GET  /eve/<build>/cubes
GET  /eve/<build>/sof/hulls/<hull>/respathinserts
POST /eve/<build>/sof/hulls/<hull>/respathinserts/<insert>/resolve
```

The resolve request accepts `{ "paths": [...] }` and returns a positional
array. It inserts only candidates present in the composed exact-build resource
view and otherwise returns the original path.

## GPU-free SOF routes

The command-line service opens the selected exact resource build and gives the
runtime SOF layer the complete composed `res:/` file list. Its default lazy
mode boots `res:/dx9/model/spaceobjectfactory/generic.black`, enumerates
collection names from the index without decoding them, and loads individual
named Black records when a route needs them. Pass `--sof-full` to fetch and
decode `res:/dx9/model/spaceobjectfactory/data.black` when the build is opened.

```text
GET /eve/<build>/sof/hulls
GET /eve/<build>/sof/factions
GET /eve/<build>/sof/races
GET /eve/<build>/sof/materials
GET /eve/<build>/sof/layouts
GET /eve/<build>/sof/patterns

GET /eve/<build>/sof/hulls/<hull>
GET /eve/<build>/sof/hulls/<hull>/patterns/
GET /eve/<build>/sof/factions/<faction>
GET /eve/<build>/sof/races/<race>
GET /eve/<build>/sof/materials/<material>
GET /eve/<build>/sof/layouts/<layout>
GET /eve/<build>/sof/patterns/<pattern>/hulls/<hull>
GET /eve/<build>/sof/dna/<dna>
GET /eve/<build>/sof/dna/<dna>/expanded
GET /eve/<build>/sof/dna/<dna>/visibilityGroups
```

Collections are sorted unique canonical lowercase names. Detail lookups are
case-insensitive and return the record's values from the runtime SOF library's
`Fetch<Kind>`: a detached copy with `_type` on every object and JavaScript member
keys. tools-core does not define a second catalog shape. They are answered in the
default lazy mode only; with `--sof-full` they answer 501. The pattern/hull route returns only that one
runtime SOF pattern application. The hull/patterns route returns the sorted
canonical names of patterns with a runtime SOF application for that hull. In
lazy mode that one relation requires reading the indexed pattern records; use
`--sof-full` for workloads that repeatedly scan whole catalogs. A known hull
without applications returns `[]`; an unknown hull returns `404`.

The DNA route returns the runtime SOF layer's plain **model-values graph**: one nested,
JSON-compatible value carrying `_type` on polymorphic nodes and `_id`/`_ref`
only where topology demands shared identity. A consumer rebuilds it directly
with `RootClass.from(values)`.

The `/expanded` suffix returns the same wrapper-free values shape with the
registered runtime Trinity and audio class defaults filled in. Tools-core loads
those class families, then asks the runtime SOF projection for
`populateDefaults: true`; it does not maintain a second defaults algorithm. The
plain-data operation uses `CjsSchema.applyDefaults`: constructors are used only
to discover a class's cached field-initializer defaults, and the authored graph
is never hydrated or initialized. Authored properties win, collections replace
their defaults, structs merge, and `_id`/`_ref` are preserved. The unsuffixed
route remains the canonical sparse SOF answer.

There is no document form: the runtime SOF emits model values only.

The selector is a path segment rather than a `?format=` query for a concrete
reason: a DNA command separator may be sent either as a literal `?` or as `%3F`,
and the service treats a literal `?` after `/sof/dna/` as part of the DNA rather
than discarding it as an HTTP query. A query parameter here would be read as DNA
and the lookup would fail.

The sparse values route loads no graph classes. The `/expanded` route lazily
loads both runtime Trinity and runtime audio class families because SOF names
`AudEmitter` in `TriObserverLocal.observer`. Those subpaths are data-only and
create no AudioContext, but every emitted `_type` must resolve; unknown fragment
types fail explicitly.

The `visibilityGroups` route reports how the DNA's faction gates the selected
hulls' attachment sets: the groups the faction `declared`, the groups the hulls
`authored`, the resulting `visible` and `hidden` names, and one record per
gated set. It answers which sets a build emits without building the object.

Friendly builds resolve through the normal target index policy. Response
headers report the selected exact numeric build, and the decoded catalog is
reused by exact target/build identity. Missing records or unbuildable
selections return `404`, malformed paths or DNA return `400`, and catalog/DNA
routes return `501` only when the SOF service is not configured.

## SDE routes

```text
GET /eve/latest/sde
GET /eve/<sde-build>/sde/<table>?limit=100&offset=0
GET /eve/<sde-build>/sde/<table>/<id>
GET /eve/<sde-build>/sde/<table>?query=<text>
GET /eve/<sde-build>/sde/<table>?field=groupID&value=25
GET /eve/<sde-build>/sde/skins?field=types&contains=587
GET /serenity/latest/sde[/<table>[/<id>]]
GET /infinity/latest/sde[/<table>[/<id>]]
```

These routes read the SDE's tables as they were published. They are
**inspection**: a way to reach the ninety-odd tables nothing has wrapped yet,
and a way to check a composed answer against its source. They are not the
supported consumer surface, because language resolution, per-world labels,
derivations and sidecars all live in the composed topics, and those are exactly
what a table read leaves a consumer to get wrong. Reaching for `sde/*` in a
product means an endpoint is missing.

## Icon routes

```text
GET /<target>/<sde-build>/icons
GET /<target>/<sde-build>/icons/<iconID>
```

The collection is keyed by icon identifier; detail returns the same record:

```json
{
  "iconID": 355,
  "resPath": "res:/ui/texture/icons/13_64_10.png"
}
```

`resPath` is lower-case and always has an explicit extension. Existing
extensions such as `.jpg` are retained; a source path with no extension denotes
a PNG. Consumers fetch it through the ordinary resource route.

This is not a duplicate of CCP's image service. That service accepts a
`typeID` at `types/<typeID>/icon`; an SDE `iconID` identifies a UI/category icon
and has no image-service category. Raw source spelling remains available from
`sde/icons` for inspection.

## DNA routes

```text
GET /eve/<sde-build>/dna/resolve?typeID=587&skinID=<skin-id>
GET /eve/<sde-build>/dna/resolve?name=<type-name>
GET /eve/<sde-build>/dna/search?q=<term>&limit=40
GET /eve/<sde-build>/dna/identify?dna=<dna>
```

None is a table lookup, which is why none lives under `sde`.

`dna/resolve` answers type + skin -> DNA, with the joined identity:

```jsonc
{
  "target": "eve", "build": "<sde-build>",
  "typeID": "587", "graphicID": "46", "skinID": null,
  "skinMaterialID": null, "materialSetID": null, "graphicMaterialSetID": null,
  "typeName": "Rifter", "dna": "mf4_t1:minmatarbase:minmatar"
}
```

With a skin, the skin fields are filled and `skinName` and `materialSetName`
join `typeName`. A selection that matches nothing answers 404 and an ambiguous
one 409, each with `error` and the `selection` it was given.

`dna/identify` answers one whole DNA with the type, and the skin when it has
one, that it belongs to: the same record `dna/resolve` gives for that type and
skin. The first exact match of the DNA wins; failing that, the first exact match
of its base `hull:faction:race`. The index models only the `material?`, `pattern?`
and `respathinsert?` clauses, so a DNA carrying any other clause matches only
through its base. A skin's base carries the skin's faction, so such a skinned
DNA usually answers 404, and a base that is a faction-only skin's DNA answers
that skin. Where several records match exactly, the first in table order wins.
The answer's `dna` is the matched record's DNA. The index holds published ships
and structures only. When neither matches, the type is not known and the route
answers 404 with `error` and `selection: { "dna": ... }`.

`dna/search` is the inverse of `dna/resolve`, and takes a whole DNA, a partial
one, or any single part of one — a hull, faction, race, pattern, material or
insert:

```jsonc
{
  "target": "eve", "build": "<sde-build>", "query": "ab1_t1",
  "total": 68, "truncated": false,
  "matches": [
    { "base": "ab1_t1:amarrbase:amarr", "mesh": null, "pattern": null,
      "resPathInsert": null, "typeID": 642, "skinID": null,
      "dna": "ab1_t1:amarrbase:amarr", "exact": true, "extra": 0, "matched": 0 }
  ]
}
```

The query goes in `q` rather than the path because a DNA carries `:` and `;`,
which a path would force every caller to encode. `total` is the count before
`limit`, so a caller can tell a page from the whole answer.

A DNA is matched as a record, not a string: only the first three segments are
positional, the clauses may appear in any order, and ranking prefers exact
record matches before partial matches. `BuildDnaIndex` owns the stored index
shape and `QueryDnaIndex` owns this matching contract.

SDE `latest` resolves independently from app/resource `latest`, and **an SDE is
never guaranteed to match the current client build**, because the two are
published on unrelated schedules. Treat an SDE answer as reference data keyed by
its own SDE build, never as an attribute of the resource build, and never put
the `build` field of an SDE response onto a resource route. Resolve both facets
once from `/<target>/latest/build`. See [Build references](#build-references).

Serenity and Infinity use their own generated SDEs. They never answer from the
EVE SDE as an implicit provider fallback; when a target has no prepared source,
the request fails rather than returning another world's data.

Preparation is therefore forward-looking with a staleness fallback. A missing
SDE is prepared on its first request by default (`--no-sde-auto-prepare`
disables this), and when a newer one is not or cannot be acquired the service answers
from the **newest prepared SDE it has** rather than failing, because a stale SDE is
the expected steady state and an older one generally cannot be re-acquired.
Response headers report the SDE build that actually answered, so a consumer can
always tell which one it is reading. A richer surface for reporting
resource-build/SDE-build divergence is planned but not yet specified.

## Skill plan route

```
GET  /<target>/<build>/skills/plan?skills=20531,11207
POST /<target>/<build>/skills/plan     { "skills": [ 20531, 11207 ] }
```

## Type routes

```
GET /<target>/<build>/types                       what this answer is built from
GET /<target>/<build>/types/<typeID>              one composed type
GET /<target>/<build>/types/<typeID>/variations   the family it belongs to
GET /<target>/<build>/types/<typeID>/traits       its skill and role bonuses
GET /<target>/<build>/types/<typeID>/mastery      what each mastery level needs
```

A **composed** answer, not a table row. `sde/types/{id}` returns the published
row inside a `payload` wrapper and goes on meaning exactly that — the SDE's own
data and nothing else. This route is the identity plus the fields the SDE does
not carry.

That separation is the point rather than a detail. Some of what this route
returns is a reading of ours rather than a published row, and putting such a
reading inside a route that says *here is the SDE row* would make it
indistinguishable from published data, in the place a consumer is least likely
to look.

```json
{
  "typeID": 28661,
  "name":        { "text": "Kronos", "language": "en" },
  "groupID": 900, "volume": 486000, "published": true,
  "manufacturers": [ 1000109 ],
  "manufacturerNames": { "1000109": { "text": "Duvolle Laboratories", "language": "en" } },
  "quote":       { "text": "Unparalleled innovation has led to undeniable strength.", "language": "en" },
  "quoteAuthor": { "text": "Joroutte Duvolle", "language": "en" }
}
```

`?lang=` picks the language, and every resolved value reports the language it
actually got. It never assumes English: a zh-primary target carries `zh` and no
`en` at all, so an `en`-only reader would report every type as nameless.

## Map routes

New Eden as addressable documents: regions, constellations, systems, and the
celestials inside them.

```text
GET /eve/<sde-build>/map
GET /eve/<sde-build>/map/search?q=<text>&kind=<kind>&limit=25
GET /eve/<sde-build>/map/regions
GET /eve/<sde-build>/map/regions/<regionID>
GET /eve/<sde-build>/map/regions/<regionID>/constellations
GET /eve/<sde-build>/map/constellations/<constellationID>
GET /eve/<sde-build>/map/constellations/<constellationID>/systems
GET /eve/<sde-build>/map/systems/<systemID>
GET /eve/<sde-build>/map/systems/<systemID>/celestials?kind=planet,moon
GET /eve/<sde-build>/map/systems/<systemID>/{stars|planets|moons|belts|stations|stargates}
GET /eve/<sde-build>/map/celestials/<celestialID>
```

`jumpgates` is accepted as an alias for `stargates`. Every entity is addressable
by its own id; the nested forms are for navigation and are never required to
reach a record.

Positions are `[x, y, z]` arrays and rotations `[x, y, z, w]`. Every answer
that carries a position also carries a `frame` block that declares the axes,
handedness and units, and nothing is rounded. Positions are float64 metres: use
`localPosition` (relative to the parent named in `orbit`) for anything a
float32 renderer places, and never a system's galactic `position`. Stargates
have no parent. Anything with artwork carries `graphicID` and a `graphics`
object (`expand=graphics`) whose paths are the ones the resource route serves.

Celestial names, stargate orientation, the sun's colour and intensity, and the
nebula stamped onto every level are computed, not published; `CjsToolMap`'s
JSDoc states each rule and the measurement behind it. `scene.postProcess` is
always `null`. An id does not say what kind of thing it is: stars, planets,
moons and belts interleave in one range.

`GET /map` reports whether the `mapIndex` derivation is present or `degraded`.
Materialise it for a database already on disk with
`node bin/cjs-sde-prepare.js --build <build> --refresh`.

## Dogma routes

What a type's attributes are, and what they become once skills are applied.

```text
GET  /<target>/<sde-build>/dogma
GET  /<target>/<sde-build>/dogma/types/<typeID>?sections=fitting&lang=en
POST /<target>/<sde-build>/dogma/evaluate
```

The `GET` form evaluates the published hull with no skills, so it is cacheable
by URL alone. The `POST` form takes a profile. It is a `POST` because a complete
skill map does not fit a query string, and it mutates nothing: the same body
always answers the same way for a given build.

```jsonc
{
  "typeID": 12743,
  "profile": {
    "mode": "none | manual | automatic",
    "skills": [ { "typeID": 3426, "level": 5 } ]
  },
  "sections": [ "fitting" ]
}
```

The answer separates what was published from what was computed, and says who
did the computing:

```jsonc
{
  "target": "eve", "provider": "ccp", "build": "<sde-build>",
  "typeID": 12743,
  "name": { "text": "Viator", "language": "en" },
  "profile": { "mode": "manual", "skillCount": 2, "skillHash": "…" },
  "base":      { "cpuOutput": 250,   "powerOutput": 135 },
  "effective": { "cpuOutput": 312.5, "powerOutput": 168.75 },
  "applied": [
    { "attribute": "cpuOutput", "operation": "postPercent", "amount": 25,
      "effectID": 397, "sourceTypeID": 3426, "sourceLevel": 5,
      "from": 250, "to": 312.5 }
  ],
  "unsupportedEffects": [],
  "unavailableAttributes": []
}
```

## Industry routes

The public, base recipe for one type.

```text
GET /<target>/<sde-build>/industry/types/<typeID>?lang=en
```

```jsonc
{
  "target": "eve", "provider": "ccp", "build": "<sde-build>",
  "type": { "typeID": 12743, "name": { "text": "Viator", "language": "en" } },
  "blueprint": {
    "typeID": 12744,
    "activities": [ "copying", "invention", "manufacturing", "research_material" ],
    "manufacturing": { "time": 0, "materials": [], "products": [], "skills": [] }
  },
  "reprocessedMaterials": [],
  "unsupportedSections": []
}
```

## Skills routes

What a thing needs trained, and what a skill opens up. Published data, so no
authorization — and it works on the zh-primary targets, which have no ESI at all.

```text
GET /<target>/<sde-build>/skills/types/<typeID>?lang=en
GET /<target>/<sde-build>/skills/<skillTypeID>?lang=en
```

`skills/types/{id}` answers `required` (what is written on the type),
`closure` (everything reachable, shallowest first) and `masteries`.
`skills/{id}` answers a skill's `rank`, its own prerequisites, and `unlocks`.

## Fitting routes

Pasted fits in, one normalized loadout out.

```text
GET  /<target>/<sde-build>/fitting
POST /<target>/<sde-build>/fitting/parse?lang=en
```

`POST` because a fit is pasted: EFT is multi-line and a chat link carries angle
brackets, neither of which belongs in a query string. It stores nothing — the
same text always parses the same way for a given build.

```jsonc
{ "text": "[Rifter, My Fit]\n\nDamage Control II\n…" }   // EFT, DNA, or a chat link
{ "fitting": { "ship_type_id": 587, "items": [ … ] } }   // an ESI saved fitting
```

Both forms answer the same record, plus every wire form beside it, so a caller
that pasted EFT can hand back a chat link without a second call:

```jsonc
{
  "target": "eve", "build": "<sde-build>",
  "source": { "kind": "eft", "fittingID": null },
  "name": "My Fit", "shipTypeID": 587, "shipName": "Rifter",
  "items": [
    { "typeID": 2913, "name": "425mm AutoCannon II", "quantity": 1,
      "flag": "HiSlot0", "slot": "high", "position": 0, "fitted": true,
      "category": "module" }
  ],
  "formats": { "dna": "587:2913;2:…::", "chatLink": "<url=fitting:…>My Fit</url>", "eft": "[Rifter, My Fit]\n…" }
}
```

## Service routes

```text
GET  /v1/health
GET  /v1/skinr[/facets|/cards|/designs/<id>[?form=raw]|/listings/<id>]
GET  /v1/identity/resolve?q=<name>&kind=<kind>
GET  /v1/identity/characters/<characterID>
GET  /v1/market/orders?region=<regionID>&type=<typeID>
GET  /v1/market/history?region=<regionID>&type=<typeID>
GET  /v1/market/plex
POST /v1/resources/resolve   { source, logicalPath, options? }
POST /v1/resources/fetch     { source, logicalPath, options? }
```

These sit under `/v1/` rather than a target route because none of them is an
attribute of a client build. `health` reports the protocol, capabilities and
the ESI compatibility date the service uses. The SKINR routes read designs and
listings this service has already harvested; they need no token. Identity and
market answers come from ESI; market responses let a browser cache them for a
short time only, whatever ESI allows. The two resource routes take an exact
numeric `source.build` and a `source.provider`; `fetch` fills the cache and
reports the resolution, size, cache path and whether it was a cache hit.

Each of these answers `501` when the service was started without the part it
needs, and `400` for a malformed id, region, type or kind.

## Authenticated ESI routes

```text
GET /v1/auth/esi/status
GET /v1/auth/esi/login
GET /v1/auth/esi/callback
GET /v1/auth/esi/skinr
GET /v1/auth/esi/fittings
```

These are **not** `/<target>/<build>/` routes: they belong to the single stored
user grant, not to a build. The service listens on loopback only and holds one
token; it is not a multi-user authorization server, and a deployed multi-user
product needs its own per-user token custody rather than this.

`GET /v1/auth/esi/fittings` lists the saved fittings of the **stored token's
own** character. A supplied `characterID` is ignored — the character comes from
the token, which is what stops the route becoming an authorization bypass.

| Status | Meaning |
| --- | --- |
| `501` | no `CJS_ESI_CLIENT_ID`, so SSO is unconfigured |
| `401` | no stored token — run `npm run login:eve` |
| `409` | a token stored before character capture; sign in again |
| `403` | the grant does not cover `esi-fittings.read_fittings.v1` |
| `502` | ESI answered, and it was not a refusal |
| `200` | `{ characterId, characterName, fittings: [ … ] }` |

The `403` is worth its own status: adding a scope to `CJS_ESI_SCOPES` does not
upgrade an existing refresh token, so a grant issued earlier keeps working for
everything except the new endpoint. Told only "upstream failed", a user
retries forever instead of authorizing again.

No response carries an access or refresh token, and there is a test asserting
the bytes.

## SKIN and SKINR routes

```text
GET /eve/<sde-build>/skin
GET /eve/<sde-build>/skin/<section>
GET /eve/<sde-build>/skin/<section>/<id>
GET /eve/<sde-build>/skinr
GET /eve/<sde-build>/skinr/<section>
GET /eve/<sde-build>/skinr/<section>/<id>
```

Whole-library and section responses use the same canonical records as the
offline generated JSON.

## Weapon routes

```text
GET /eve/<sde-build>/weapons
GET /eve/<sde-build>/weapons/lookup?name=<name>
GET /eve/<sde-build>/weapons/search?name=<name>
GET /eve/<sde-build>/weapons/types/<weapon-typeID>
GET /eve/<sde-build>/weapons/types/<weapon-typeID>/ammunition
GET /eve/<sde-build>/weapons/types/<weapon-typeID>/ammunition/<ammunition-typeID>
GET /eve/<sde-build>/weapons/ammunition/<ammunition-typeID>
GET /eve/<sde-build>/weapons/projectiles[/<graphicID>]
GET /eve/<sde-build>/weapons/groups[/<groupID>]
```

Ammunition compatibility comes from dogma charge groups and size, not filename
or market-name guessing. Weapon records expose `slot` as the weapon's natural
collection (`turrets`, `xlTurrets`, `launchers`, `bombs`, `atomics`, or
`chains`). `compatibleSlots` retains that collection first and additionally
names `xlTurrets` for any XL weapon; launcher size is normalized from its SDE
group when the type omits dogma `chargeSize`. Records also retain `iconID`,
meta/tech fields, and the explicit `published` state. When the weapon's SDE
graphic names them, `sofFactionName` and `sofRaceName` carry that graphic's own
SOF faction and race: the faction a turret is painted with (Carbon's
`SetupTurretMaterialFromFaction`). A graphic without them omits both fields.

Projectile graphics remain a separate official launcher catalog. Each
ammunition record names its `projectileGraphicID` when its authored impact
graphic shares the projectile's resource folder; projectile records carry the
matching ammunition identifiers and a source-derived display name.

## Related documentation

- [Run the local service](../guides/local-service.md)
- [Cache and persistent overlays](../concepts/cache-and-overlays.md)
