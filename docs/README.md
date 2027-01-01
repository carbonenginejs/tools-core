# Tools-core documentation

Status: Evolving  
Scope: `@carbonenginejs/tools-core`  
Audience: Users, integrators, contributors, and maintainers  
Summary: Entry point for the Node toolchain, generated-library, and local-service documentation.

> **Upcoming deprecation.** tools-core is being replaced by new, separate tools packages and receives no new
> features.

> **This tree is the package's PUBLIC documentation. It ships inside the npm
> artifact**, so it carries nothing private — no machine paths, no credentials,
> no internal-only material — and it describes what the shipped package does:
> its concepts, references and guides.
>
> Internal decisions, direction and research are kept separately and are not in
> this tree. The two are split by audience, not by topic, which means **a
> question can be owned here and be invisible from there, and the reverse**. If
> you are looking for what this package does or refuses to do, this tree is
> authoritative — check it before concluding a page does not exist.

## Purpose

`@carbonenginejs/tools-core` acquires exact-build inputs, validates and caches
payloads, builds deterministic libraries, and optionally exposes those results
through local Node services.

## Use this package when

Use tools-core for Node-side preparation, build orchestration, persistent
caches, or local HTTP services that require credentials and server policy.
Browser code does not import it: a browser reaches tools-core through its HTTP
routes. Runtime graph and domain behavior remain in their owning runtime
subpaths.

## Where it fits

Tools-core consumes public format and runtime boundaries to prepare artifacts.
It may serve browsers, Blender, local applications, and build systems, but
runtime packages never import it.

```text
format/runtime packages
          |
          v
      tools-core  ----> generated libraries and exact-build caches
          |
          +------> local HTTP services
                             |
                             v
                browsers, Blender and applications
```

## Start here

- [Architecture and boundaries](architecture.md)
- [Build generated libraries](guides/generated-libraries.md)
- [Build a profile-driven SDE](guides/sde-builds.md)
- [Prepare exact-build cache inputs](guides/prefetch.md)
- [Build a SOF bundle](guides/sof-bundles.md)
- [Run the local service](guides/local-service.md)

## Documentation map

- [Cache and persistent overlays](concepts/cache-and-overlays.md)
- [Exact-build cache prefetch](guides/prefetch.md)
- [Profile-driven SDE builds](guides/sde-builds.md)
- [Local HTTP route reference](reference/http-routes.md)
