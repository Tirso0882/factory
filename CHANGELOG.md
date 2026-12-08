# Changelog

## [0.1.14](https://github.com/Tirso0882/factory/compare/v0.1.13...v0.1.14) (2026-12-08)


### Features

* narrow the reviewer to spec, correctness and safety ([#67](https://github.com/Tirso0882/factory/issues/67)) ([#90](https://github.com/Tirso0882/factory/issues/90)) ([8c32e25](https://github.com/Tirso0882/factory/commit/8c32e259712519b4a0c3252fce879258955bca0f))
* **plan:** send back a ticket the factory can't verify or decide ([#123](https://github.com/Tirso0882/factory/issues/123)) ([62f7993](https://github.com/Tirso0882/factory/commit/62f7993b645b24de8839faaca8bd45f324cb302f))
* **review:** narrow the reviewer's fixes to spec, standards, correctness and safety ([#67](https://github.com/Tirso0882/factory/issues/67)) ([8c32e25](https://github.com/Tirso0882/factory/commit/8c32e259712519b4a0c3252fce879258955bca0f))


### Bug Fixes

* **sandbox:** give every sandbox a private home, so tools like swc accept it ([#124](https://github.com/Tirso0882/factory/issues/124)) ([8c423ad](https://github.com/Tirso0882/factory/commit/8c423ad76492c03a9f9c73700c788d53ee2e8d84))

## [0.1.13](https://github.com/Tirso0882/factory/compare/v0.1.12...v0.1.13) (2026-12-07)


### Features

* **auto-merge:** hold auto-merge while the reviewer left findings unfixed ([#122](https://github.com/Tirso0882/factory/issues/122)) ([647072c](https://github.com/Tirso0882/factory/commit/647072ceaeaebe4d813cefd7cece2cc8896ed342))
* **review:** have the reviewer fix the defects it finds and list what it leaves unfixed in the pull request ([#118](https://github.com/Tirso0882/factory/issues/118)) ([6599225](https://github.com/Tirso0882/factory/commit/6599225ec7e42ea616ba4f65d0d47636c3c92878))

## [0.1.12](https://github.com/Tirso0882/factory/compare/v0.1.11...v0.1.12) (2026-12-06)


### Features

* **review:** start fresh spec and standards subagents before the reviewer's own pass ([#115](https://github.com/Tirso0882/factory/issues/115)) ([2f91912](https://github.com/Tirso0882/factory/commit/2f91912848ea6f26b912b2aaa7c231b65d8cc689))
* turn on auto-merge for a pull request that passes every gate, opt-in ([#116](https://github.com/Tirso0882/factory/issues/116)) ([803a6e3](https://github.com/Tirso0882/factory/commit/803a6e3cd1b1ab2e08dfb5d761f9fed0c957c2fa))


### Bug Fixes

* keep an errored session's transcript and name why the agent exited ([#112](https://github.com/Tirso0882/factory/issues/112)) ([b3b6885](https://github.com/Tirso0882/factory/commit/b3b6885bba3740f5467232d2b5262ca66c57f238))

## [0.1.11](https://github.com/Tirso0882/factory/compare/v0.1.10...v0.1.11) (2026-12-06)


### Features

* **bench:** replay the reviewer on known defects and count what it catches ([#111](https://github.com/Tirso0882/factory/issues/111)) ([cb03939](https://github.com/Tirso0882/factory/commit/cb03939799682c973194c0e4aac6ac17e8fedd2c))
* build in committed vertical slices, to the project's coding standards ([#108](https://github.com/Tirso0882/factory/issues/108)) ([22900ab](https://github.com/Tirso0882/factory/commit/22900ab9adfa328c51b96cc1a1cfc65c3388fa71))
* note on the pull request which commit CI passed on ([#101](https://github.com/Tirso0882/factory/issues/101)) ([42bf76c](https://github.com/Tirso0882/factory/commit/42bf76c417bd24fa63224d40c5a2cf7c767f39f7))
* **publish:** drop a passed check from the pr's not verified list ([#100](https://github.com/Tirso0882/factory/issues/100)) ([1ca475a](https://github.com/Tirso0882/factory/commit/1ca475a54fd077ebefa8f0fa9bae5a0b495f667b))

## [0.1.10](https://github.com/Tirso0882/factory/compare/v0.1.9...v0.1.10) (2026-12-04)


### Features

* scan the CI and review fix loops for weakened checks ([#95](https://github.com/Tirso0882/factory/issues/95)) ([4e59d08](https://github.com/Tirso0882/factory/commit/4e59d0867e87541cd0accf27fbbe0f626cc8c511))

## [0.1.9](https://github.com/Tirso0882/factory/compare/v0.1.8...v0.1.9) (2026-12-04)


### Features

* resume the session after API trouble ([#66](https://github.com/Tirso0882/factory/issues/66)) ([#91](https://github.com/Tirso0882/factory/issues/91)) ([b1eea2c](https://github.com/Tirso0882/factory/commit/b1eea2c58c7ec84c918159c4add453a7135e9f2c))
* run only the reviewer on a branch, to replay past reviews ([#92](https://github.com/Tirso0882/factory/issues/92)) ([#94](https://github.com/Tirso0882/factory/issues/94)) ([323aa8e](https://github.com/Tirso0882/factory/commit/323aa8e2f57f6e33520920a75dc367b6a73e188c))

## [0.1.8](https://github.com/Tirso0882/factory/compare/v0.1.7...v0.1.8) (2026-12-04)


### Features

* cap each session's turns and spend ([#59](https://github.com/Tirso0882/factory/issues/59)) ([#83](https://github.com/Tirso0882/factory/issues/83)) ([23ffa6f](https://github.com/Tirso0882/factory/commit/23ffa6f352eb7197c6977698d462bf41349cfa28))
* cap the command output an agent keeps ([#63](https://github.com/Tirso0882/factory/issues/63)) ([#87](https://github.com/Tirso0882/factory/issues/87)) ([a85e9cd](https://github.com/Tirso0882/factory/commit/a85e9cdb7f99dbcc0ef9afb7c7e6af54d3d60f60))
* check the base branch before the first ticket ([#57](https://github.com/Tirso0882/factory/issues/57)) ([#78](https://github.com/Tirso0882/factory/issues/78)) ([751e3e7](https://github.com/Tirso0882/factory/commit/751e3e7859eee2fe48139657674a2d611441ff19))
* deny the tools no factory agent uses ([#60](https://github.com/Tirso0882/factory/issues/60)) ([#84](https://github.com/Tirso0882/factory/issues/84)) ([d5d7553](https://github.com/Tirso0882/factory/commit/d5d7553e41d0f87eddc6149cad5afdf002e42f20))
* flag a large diff ([#64](https://github.com/Tirso0882/factory/issues/64)) ([#88](https://github.com/Tirso0882/factory/issues/88)) ([8b61250](https://github.com/Tirso0882/factory/commit/8b61250ffb120057756b5d762db674b85655dae0))
* keep a stopped ticket's uncommitted work as a wip commit ([#74](https://github.com/Tirso0882/factory/issues/74)) ([595f088](https://github.com/Tirso0882/factory/commit/595f088582949f1898b3d98089247a202893b333))
* keep the transcript of a session killed with its ticket's run ([#76](https://github.com/Tirso0882/factory/issues/76)) ([9873186](https://github.com/Tirso0882/factory/commit/9873186d2bc191f4214964984954ea8348b44b12))
* record each session's cost, turns and rate limit in the summary ([#75](https://github.com/Tirso0882/factory/issues/75)) ([c40f2d4](https://github.com/Tirso0882/factory/commit/c40f2d408b7bb89444e07e37dadf651582ffe5a3))
* refuse a branch that weakens a check ([#81](https://github.com/Tirso0882/factory/issues/81)) ([c1a0632](https://github.com/Tirso0882/factory/commit/c1a06326218996f2daf0c50bca7ab046bfbb8d28))
* run subagents and the planner on Sonnet ([#86](https://github.com/Tirso0882/factory/issues/86)) ([fad88e8](https://github.com/Tirso0882/factory/commit/fad88e825085c5ade0721cab6893b6d41354db23))
* stop starting tickets near the subscription's limit ([#89](https://github.com/Tirso0882/factory/issues/89)) ([c3e5388](https://github.com/Tirso0882/factory/commit/c3e5388c9ab1c6f8d0b4c5fd79636122eb087318))
* stop the run when the subscription limit is reached ([#72](https://github.com/Tirso0882/factory/issues/72)) ([84952e5](https://github.com/Tirso0882/factory/commit/84952e5dda306c9e15f39ab15bc4ac43187ec4d3))
* stop the setup steps on Ctrl-C and the ticket's deadline ([#79](https://github.com/Tirso0882/factory/issues/79)) ([#80](https://github.com/Tirso0882/factory/issues/80)) ([294a275](https://github.com/Tirso0882/factory/commit/294a275002001b7e19e475aae79e63a3552951a4))
* the host runs the checks in the sandbox ([#56](https://github.com/Tirso0882/factory/issues/56)) ([#77](https://github.com/Tirso0882/factory/issues/77)) ([ac4d971](https://github.com/Tirso0882/factory/commit/ac4d971d76f1d2f0910b129cacc51ce10bdb8e87))
* the reviewer writes the pull request ([#85](https://github.com/Tirso0882/factory/issues/85)) ([c4ae45d](https://github.com/Tirso0882/factory/commit/c4ae45de0700a778a86730a27f386acd995e5dd9))


### Bug Fixes

* **deps:** upgrade sandcastle to 0.18.0 ([#68](https://github.com/Tirso0882/factory/issues/68)) ([470f92b](https://github.com/Tirso0882/factory/commit/470f92b4b7327b9f26f61d9c74e723afbde87513))
* keep each sandbox's worktree until no sandbox is open ([#71](https://github.com/Tirso0882/factory/issues/71)) ([5298a1a](https://github.com/Tirso0882/factory/commit/5298a1a9a297c3d65b1606ab4341d3ee43c475a5))

## [0.1.7](https://github.com/Tirso0882/factory/compare/v0.1.6...v0.1.7) (2026-11-29)


### Bug Fixes

* keep sandbox env values out of bwrap's command line ([#47](https://github.com/Tirso0882/factory/issues/47)) ([de6a252](https://github.com/Tirso0882/factory/commit/de6a252fb6e93f782c16dce363311feb26a3af1a))
* sign the factory's pull requests and comments as factory, linking its repo ([#45](https://github.com/Tirso0882/factory/issues/45)) ([6070f0e](https://github.com/Tirso0882/factory/commit/6070f0eea0427a6aefae49a447c7db8efd0011ad))

## [0.1.6](https://github.com/Tirso0882/factory/compare/v0.1.5...v0.1.6) (2026-11-28)


### Bug Fixes

* **deps:** upgrade sandcastle to 0.14.1 ([#40](https://github.com/Tirso0882/factory/issues/40)) ([210720c](https://github.com/Tirso0882/factory/commit/210720cd7c4e0f11b7de3b131ec7ee55b3866259))

## [0.1.5](https://github.com/Tirso0882/factory/compare/v0.1.4...v0.1.5) (2026-11-28)


### Features

* **in-progress:** label what the factory is working on with factory:in-progress ([#32](https://github.com/Tirso0882/factory/issues/32)) ([3796798](https://github.com/Tirso0882/factory/commit/3796798bb35c62be9b5998033729c808cdf0a490))

## [0.1.4](https://github.com/Tirso0882/factory/compare/v0.1.3...v0.1.4) (2026-11-28)


### Bug Fixes

* pin the push lease to the commit the run started from ([#25](https://github.com/Tirso0882/factory/issues/25)) ([83c76ae](https://github.com/Tirso0882/factory/commit/83c76ae7090b1e03c8f30343eb9518684a07e4af))

## [0.1.3](https://github.com/Tirso0882/factory/compare/v0.1.2...v0.1.3) (2026-11-28)


### Features

* **init:** pick the toolchain from the repo's lockfile ([#20](https://github.com/Tirso0882/factory/issues/20)) ([db9ab9c](https://github.com/Tirso0882/factory/commit/db9ab9c1cfe9683be21ae4788ef656a1b5e5cd59))


### Bug Fixes

* change labels through the REST API, not gh issue/pr edit ([#21](https://github.com/Tirso0882/factory/issues/21)) ([e071994](https://github.com/Tirso0882/factory/commit/e0719943f886befeeca9f7a94c31d549854d3740))

## [0.1.2](https://github.com/Tirso0882/factory/compare/v0.1.1...v0.1.2) (2026-11-25)


### Features

* let the factory build its own tickets, with an npm() preset ([#18](https://github.com/Tirso0882/factory/issues/18)) ([829f937](https://github.com/Tirso0882/factory/commit/829f937b276e8e1379f2096583bfd70a06a1ad40)), closes [#8](https://github.com/Tirso0882/factory/issues/8)
* scaffold a project with factory init ([#16](https://github.com/Tirso0882/factory/issues/16)) ([e419c92](https://github.com/Tirso0882/factory/commit/e419c9206da24dcd8b4900e0b85261ab88947e17))

## [0.1.1](https://github.com/Tirso0882/factory/compare/v0.1.0...v0.1.1) (2026-11-25)


### Features

* keep the claude token once per user, in ~/.config/factory/.env ([#15](https://github.com/Tirso0882/factory/issues/15)) ([f7d9f10](https://github.com/Tirso0882/factory/commit/f7d9f102d515ef29547df63845fb118b736a1438))
* pick the sandbox from the host platform ([#4](https://github.com/Tirso0882/factory/issues/4)) ([#13](https://github.com/Tirso0882/factory/issues/13)) ([6cc89b7](https://github.com/Tirso0882/factory/commit/6cc89b7d8c731338f7dd6d00767c73959ef7d97d))
