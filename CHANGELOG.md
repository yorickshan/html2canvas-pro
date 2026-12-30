## [2.8.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.8.0...v2.8.1) (2026-12-30)

### Bug Fixes

* **render:** preserve rem layout and match macOS font smoothing ([b89756a](https://github.com/yorickshan/html2canvas-pro/commit/b89756aaa24ecc925ea69ebef6b34fd014350867))
* **security:** bound proxy work and resolve CodeQL alerts ([2a67b6f](https://github.com/yorickshan/html2canvas-pro/commit/2a67b6f858cd7b09ce84e558f8d649bdb2ab6258))

## [2.8.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.7.1...v2.8.0) (2026-12-29)

### ⚠ BREAKING CHANGES

* **render:** The minimum supported browsers are Chrome 120, Edge 120,
  Firefox 125 and Safari 17.0. The public capture API is unchanged.

### Bug Fixes

* **css:** apply the fill rule of clip-path polygon() and path() ([de08109](https://github.com/yorickshan/html2canvas-pro/commit/de0810931465fe7993b2c45ea9a433e85d174208))
* **css:** support calc() in border-radius and translate ([37853f1](https://github.com/yorickshan/html2canvas-pro/commit/37853f1c15904bcf252cf5b992e7b1a8f32ae558))
* **render:** draw outlines with a negative outline-offset inside the box ([84e8c72](https://github.com/yorickshan/html2canvas-pro/commit/84e8c725d20ce8b4632d7ea75875049eb3e461dc))
* **render:** match Core Graphics gradient and mask coverage ([d5102ad](https://github.com/yorickshan/html2canvas-pro/commit/d5102ad054dc97970fd9c3c4320da1f2c316bf4d))
* **render:** match Gecko text coverage and ligature emphasis ([b807ae6](https://github.com/yorickshan/html2canvas-pro/commit/b807ae6e6d3b9a16d1259236fba85706fadb3897))
* **render:** paint scalable WebKit controls and inline SVG widget marks ([c080547](https://github.com/yorickshan/html2canvas-pro/commit/c080547530b0775bd1f9a2472231bbc17e51e4fc))
* **render:** stop ancestor text decorations at ruby annotations ([7d7e25a](https://github.com/yorickshan/html2canvas-pro/commit/7d7e25ae4804f6928995000581b4bdf3a781ce61)), references [#280](https://github.com/yorickshan/html2canvas-pro/issues/280)

### Performance Improvements

* shrink standalone bundles and bound WebKit shadow clipping ([fe9f466](https://github.com/yorickshan/html2canvas-pro/commit/fe9f466a606368affd091381ed77b925795de90c))

### Code Refactoring

* **render:** streamline DOM capture and canvas compositing ([6611b8f](https://github.com/yorickshan/html2canvas-pro/commit/6611b8f564259af6a90042ae5055d2d09c05ec6e))

## [2.7.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.7.0...v2.7.1) (2026-12-25)

### Bug Fixes

* **css:** number lists that use the list-item counter ([c3cd73a](https://github.com/yorickshan/html2canvas-pro/commit/c3cd73adf0f56ecf4bbd7d80db0fce2889ea9df0))
* **render:** draw disclosure markers as triangles ([c1155ab](https://github.com/yorickshan/html2canvas-pro/commit/c1155ab33728f5f2ddb89f49c567c59876f1b8c4))

## [2.7.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.9...v2.7.0) (2026-12-25)

### Features

* **render:** add a textOverflow option to clip without an ellipsis ([6ce3afc](https://github.com/yorickshan/html2canvas-pro/commit/6ce3afc726de2c42a5de0e3c9cb24e7a82b81a21)), closes [#266](https://github.com/yorickshan/html2canvas-pro/issues/266)

### Bug Fixes

* **css:** keep counters in scope for following siblings ([529184b](https://github.com/yorickshan/html2canvas-pro/commit/529184b32bbdcb9bfc117cc3af7e93bb180e2168))
* **dom:** restore nested scroll positions after the clone's stylesheets load ([f413b79](https://github.com/yorickshan/html2canvas-pro/commit/f413b79a5edb22dd2aa21a9548d394fa07778d68)), closes [#259](https://github.com/yorickshan/html2canvas-pro/issues/259)
* **dom:** skip the contents of closed <details> elements ([69cf109](https://github.com/yorickshan/html2canvas-pro/commit/69cf109b0e9a21e6e6ed9cfe4ae3edb9fc96c1d4))
* **render:** don't draw the value of range inputs as text ([a565890](https://github.com/yorickshan/html2canvas-pro/commit/a5658902368f228f71ab741af08a3a561a9a0790))
* **render:** draw cursive-script text as one string when letter-spacing is set ([d57d7b0](https://github.com/yorickshan/html2canvas-pro/commit/d57d7b07dc620fc2b561c997912e91dda4d7d266))
* **render:** draw groove, ridge, inset and outset borders ([0183f5a](https://github.com/yorickshan/html2canvas-pro/commit/0183f5aabe8556fe88a3c91e9b6a12677131715f))
* **render:** measure input text with the alphabetic baseline ([e615d0a](https://github.com/yorickshan/html2canvas-pro/commit/e615d0a578efa68f7045dd98f92214c2e7e6ea79)), closes [#264](https://github.com/yorickshan/html2canvas-pro/issues/264)

### Performance Improvements

* **render:** speed up DOM capture and improve canvas fidelity ([b8f226e](https://github.com/yorickshan/html2canvas-pro/commit/b8f226ed8038f8bd37d4f163d8f1e57b1a91fa86))

## [2.6.9](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.8...v2.6.9) (2026-12-21)

### Bug Fixes

* **css:** correct darkgoldenrod and clamp out-of-range color channels ([3776577](https://github.com/yorickshan/html2canvas-pro/commit/3776577ae597f88fde726c5387ae9fcb7c06074d))

## [2.6.8](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.7...v2.6.8) (2026-12-18)

### Bug Fixes

* **css:** pad decimal-leading-zero counters to two digits only ([f24ef4a](https://github.com/yorickshan/html2canvas-pro/commit/f24ef4a0915e2eaab30fddd9bb49579885815eed))
* **release:** improve release process and error handling in scripts ([b3b4589](https://github.com/yorickshan/html2canvas-pro/commit/b3b4589a9ea740ad16dd1f751c87ebb227046ddb))
* **render:** number a reversed list without a start attribute from its item count ([b812f5c](https://github.com/yorickshan/html2canvas-pro/commit/b812f5c9353c8ffc2ea89b097c171bd269f58b99))

## [2.6.7](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.6...v2.6.7) (2026-12-17)

### Bug Fixes

* **ci:** correct macOS WebKit job name casing ([76d6b9e](https://github.com/yorickshan/html2canvas-pro/commit/76d6b9e9342016480652e9f91691d54de0f2efbf))
* correct browser rendering and harden capture and release workflows ([d7ea7d8](https://github.com/yorickshan/html2canvas-pro/commit/d7ea7d88283b36527c368fc392d304f3883abf66))
* **css:** place conic-gradient color stops given as angles ([69b2cd7](https://github.com/yorickshan/html2canvas-pro/commit/69b2cd7d7eadaacfbef3b3aa90db95148866a0e4))
* **css:** place gradient stops without a position after the stop before them ([c2b325a](https://github.com/yorickshan/html2canvas-pro/commit/c2b325a9bc7278b8c677128da042e6590f68c84b))

## [2.6.6](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.5...v2.6.6) (2026-11-30)

### Bug Fixes

* **render:** apply input/textarea text-align exactly once ([#253](https://github.com/yorickshan/html2canvas-pro/issues/253)) ([50d985a](https://github.com/yorickshan/html2canvas-pro/commit/50d985a49460c05bf1e5bd693edd38547c421d31)), references [#228](https://github.com/yorickshan/html2canvas-pro/issues/228)

## [2.6.5](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.4...v2.6.5) (2026-11-26)

### Bug Fixes

* **clone:** unblock the readiness poll for empty-body clones ([93e56fb](https://github.com/yorickshan/html2canvas-pro/commit/93e56fbbc4d99de420b9e0f9229480fa7eb19540)), closes [#252](https://github.com/yorickshan/html2canvas-pro/issues/252)

## [2.6.4](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.3...v2.6.4) (2026-11-11)

### Bug Fixes

* **css:** treat a none hue in hsl() as 0 ([f2184e2](https://github.com/yorickshan/html2canvas-pro/commit/f2184e272c8aebee2047e1d47d007e27044e321e))

## [2.6.3](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.2...v2.6.3) (2026-11-05)

### Bug Fixes

* **test:** recapture svg-stylesheet-styles baseline in the Linux container ([af6b65f](https://github.com/yorickshan/html2canvas-pro/commit/af6b65fcd05351b410f46d05c5fc7daa99817b08)), references [#250](https://github.com/yorickshan/html2canvas-pro/issues/250)

### Performance Improvements

* **bench:** add an icon-heavy inline SVG fixture to the render benchmark ([d199dcd](https://github.com/yorickshan/html2canvas-pro/commit/d199dcdc143950b19a3db560a6921f899b4132aa))
* **clone:** inline only SVG rendering properties on cloned SVG elements ([bf54faa](https://github.com/yorickshan/html2canvas-pro/commit/bf54faa8874e92abde8583c797236aace1065601))

## [2.6.2](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.1...v2.6.2) (2026-11-04)

### Features

* **css:** honor will-change and contain as stacking-context triggers ([043038c](https://github.com/yorickshan/html2canvas-pro/commit/043038c7804a4c01ef31054c59f7826e6bc630d5))
* **render:** composite masked elements under transformed ancestors ([1f80136](https://github.com/yorickshan/html2canvas-pro/commit/1f80136ebc6caac5fe0b8ab34da48c8f680df1fe))
* **tests:** add script to recapture Chrome reftest baselines in Linux container ([df17700](https://github.com/yorickshan/html2canvas-pro/commit/df17700aa4c7a369d49c525d5c616bc09edbc13b))

### Bug Fixes

* **core:** misc audit follow-ups ([ca769f7](https://github.com/yorickshan/html2canvas-pro/commit/ca769f7f95efb9aa0ab23d3fe3f676642ddb2099))

## [2.6.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.6.0...v2.6.1) (2026-11-04)

### Features

* **badge:** add DeepWiki badge SVG for improved visibility ([0f6976c](https://github.com/yorickshan/html2canvas-pro/commit/0f6976c11ced02e9b19889811569d080aa698ed3))
* **render:** composite same-document url() filter references on the surface ([5fd004a](https://github.com/yorickshan/html2canvas-pro/commit/5fd004a2201fb4cefdefd5441dfc86166c14ed09))

### Bug Fixes

* **clone:** put the pseudo-element hide styles in the cloned <head> ([c2b6e03](https://github.com/yorickshan/html2canvas-pro/commit/c2b6e030189c590ca29e9832ed2ab6e46979bea6))
* **dom:** keep page CSS from resizing the clone's iframe container ([fb8f753](https://github.com/yorickshan/html2canvas-pro/commit/fb8f75347df0c745658a27d70dcabbcdc399ecda))

## [2.6.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.5.3...v2.6.0) (2026-10-30)

### Features

* add background color validation to the Validator class ([4305ee7](https://github.com/yorickshan/html2canvas-pro/commit/4305ee7da3534f8985648a3b1d84af3695481b32))
* add type checking for examples and update CI workflow ([4e3dda7](https://github.com/yorickshan/html2canvas-pro/commit/4e3dda757200b0819d1a13b02a562b81543e02b2))
* enhance iframe mounting and stylesheet handling ([b9f57d9](https://github.com/yorickshan/html2canvas-pro/commit/b9f57d9942745e7a1103d67446d81b919977c669))
* **tests:** add slow-css reftest for issue [#245](https://github.com/yorickshan/html2canvas-pro/issues/245) to ensure stylesheet readiness ([0f97d31](https://github.com/yorickshan/html2canvas-pro/commit/0f97d312029b82fe537778caea312155d36bb157))

### Bug Fixes

* **render:** paint non-positioned stacking contexts in the z-index: 0 layer ([8c51f71](https://github.com/yorickshan/html2canvas-pro/commit/8c51f71ca727748ba60746bd842c6c5cde1e0d8a))

## [2.5.3](https://github.com/yorickshan/html2canvas-pro/compare/v2.5.2...v2.5.3) (2026-10-29)

### Features

* implement stylesheetsReady function to ensure external stylesheets are loaded before rendering ([158a2e9](https://github.com/yorickshan/html2canvas-pro/commit/158a2e908f5396571cc6656013e905bf36adcc71))

### Bug Fixes

* **security:** prove screenshot path containment and rate-limit uploads ([37fceaf](https://github.com/yorickshan/html2canvas-pro/commit/37fceaf6bdbff78b0b9673ae558d6a01dff035da))
* **security:** resolve open CodeQL alerts on test server and doctype write ([b497e49](https://github.com/yorickshan/html2canvas-pro/commit/b497e496939c37110359a32e99031286866ba232))
* **security:** use express-rate-limit for the screenshot upload route ([1825b56](https://github.com/yorickshan/html2canvas-pro/commit/1825b567731672ae3d170c721ab431951fa9e7ce))

## [2.5.2](https://github.com/yorickshan/html2canvas-pro/compare/v2.5.1...v2.5.2) (2026-10-07)

### Features

* **render:** composite full standard filter chains; fix radial ([30c8eca](https://github.com/yorickshan/html2canvas-pro/commit/30c8ecac9a4bc6595f8768b22b87c4e9d76ba091))

### Bug Fixes

* **ci:** install the chromium engine for Playwright reftests ([c1d6642](https://github.com/yorickshan/html2canvas-pro/commit/c1d6642bd548233f7842720019d9f01d2d225232))
* **core:** close global audit findings across stacking, cache and tooling ([70815f7](https://github.com/yorickshan/html2canvas-pro/commit/70815f74df589708ac22b9083c89487052de44bf))
* **css:** repair the hsl() colour parser ([7926efe](https://github.com/yorickshan/html2canvas-pro/commit/7926efe1902b3f75d12d0ffa982a41696986230d))
* **dom:** normalize outer <svg> transforms like HTML containers ([07bcfba](https://github.com/yorickshan/html2canvas-pro/commit/07bcfbad38682dcb20c83258a0e650ff4f39f72d)), closes [#244](https://github.com/yorickshan/html2canvas-pro/issues/244)
* **render:** close P0-P2 review gaps across pipeline, CSS and tooling ([1bc20fe](https://github.com/yorickshan/html2canvas-pro/commit/1bc20fe95a6d015169bd4e9c532a9719570fb448))
* **render:** converge gradient rasterisation and de-O(n²) the tokenizer ([994bf11](https://github.com/yorickshan/html2canvas-pro/commit/994bf1145ef6edfeeae0d93604ae5c031b43ce8a))
* **render:** correct object-fit scale-down, decoration colour, border ([cab6aab](https://github.com/yorickshan/html2canvas-pro/commit/cab6aab2116f75943aff9cddf5b8c9122c8522a2))

### Performance Improvements

* **bench:** add end-to-end render benchmark against upstream 1.4.1 ([15e4705](https://github.com/yorickshan/html2canvas-pro/commit/15e470545da2a15b1c9dd8c0a7ae1e6059ee7db4))

## [2.5.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.5.0...v2.5.1) (2026-10-04)

### Features

* **css:** support repeating-conic-gradient ([11662a0](https://github.com/yorickshan/html2canvas-pro/commit/11662a0559637eafa489c1d817b49a001ce2ebd2))
* **render:** device-pixel text-clip surfaces with stroke and shadow support ([cc779b0](https://github.com/yorickshan/html2canvas-pro/commit/cc779b0ce52fdd85df84806b2843bc7ec6ad30b9))

### Bug Fixes

* **cache:** suspend LRU eviction per nested defer window ([0310530](https://github.com/yorickshan/html2canvas-pro/commit/03105308e3ddefc7ddb3cbac45faaec7927622d1))
* **cache:** suspend LRU eviction while a render preloads its images ([4934544](https://github.com/yorickshan/html2canvas-pro/commit/4934544b2c98f95b4ecda0426240072a90d2d645))
* **clone:** append ::after pseudo content after element children ([c150c75](https://github.com/yorickshan/html2canvas-pro/commit/c150c75057e7e65d186ea32051e975fff8ee6206))
* **clone:** clamp quote depth for unbalanced close-quotes ([875bbc2](https://github.com/yorickshan/html2canvas-pro/commit/875bbc27c660f8a21ba21e4009d4eb611faaf7d1))
* **css:** correct zoom coordinate space and isolated blend groups ([b4a3e03](https://github.com/yorickshan/html2canvas-pro/commit/b4a3e034b819a00a32eb20b5a82ab59bb3cd1444))
* **css:** skip unsupported image functions in list-style-image ([6285ecb](https://github.com/yorickshan/html2canvas-pro/commit/6285ecb45eec71f3c96f22151a1e741e25842b9c))
* **karma:** skip Firefox launcher with a warning when Firefox is missing ([980934a](https://github.com/yorickshan/html2canvas-pro/commit/980934adb0e6d40311ecc7a4f39dc60a85cc4986))
* **render:** contain list-style images in the 1em marker box ([31c40e8](https://github.com/yorickshan/html2canvas-pro/commit/31c40e8ddb045f841820d503eab8571e5aa7c5e6))
* **render:** correct coordinate math in mask, repeating and radial gradients ([36e3ff7](https://github.com/yorickshan/html2canvas-pro/commit/36e3ff74561b55119772ea2772cc15f913375009))
* **render:** draw list markers as geometric shapes and input accent blue ([116d2a4](https://github.com/yorickshan/html2canvas-pro/commit/116d2a4d45d3af3bdbc872964de821be42b589ec)
* **render:** keep the surface-root overflow clip inside composited surfaces ([00371f0](https://github.com/yorickshan/html2canvas-pro/commit/00371f032087b3ad62c21eada013fa2d281b534f))
* **render:** scale canvas shadow and filter metrics to device space ([7e42bff](https://github.com/yorickshan/html2canvas-pro/commit/7e42bfff34d2a1cbd7399d4d309f46be19e47dfc))
* **render:** use browser default accent blue for auto accent-color ([d0778d8](https://github.com/yorickshan/html2canvas-pro/commit/d0778d8208f290ec7f34040c44d9fed299998220)
* **server:** separate static file serving paths to prevent 404 errors ([8a652b7](https://github.com/yorickshan/html2canvas-pro/commit/8a652b76f821b213a07c0d31d54aeb2029f7f67f))
* **text:** apply -webkit-line-clamp to flow-root containers ([dfbf14f](https://github.com/yorickshan/html2canvas-pro/commit/dfbf14f74f77bb27a3b19a8699059a444ac58ffc))

## [2.5.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.4.5...v2.5.0) (2026-09-30)

### Features

* **css:** add conic/repeating-radial gradients, mask-image, backdrop-filter and more ([5e2a2ef](https://github.com/yorickshan/html2canvas-pro/commit/5e2a2efe22f1a8ab5d41ec03df1ab8c648460697))
* **css:** add text-emphasis, box-reflect, image-set and border-image outset/width ([51bee56](https://github.com/yorickshan/html2canvas-pro/commit/51bee56bd1465030ea7cdd349ad9e7e8af14873b))
* implement background-clip: text support with TextClipRenderer ([2f8cdfa](https://github.com/yorickshan/html2canvas-pro/commit/2f8cdfa35f244e6a43929869c2d6c9e9e6b9a4cb))

### Bug Fixes

* render background-clip: text with multiple text fragments ([09e487b](https://github.com/yorickshan/html2canvas-pro/commit/09e487be2dcb109553952131daa739b68816aaa6)), closes [#243](https://github.com/yorickshan/html2canvas-pro/issues/243)

## [2.4.5](https://github.com/yorickshan/html2canvas-pro/compare/v2.4.4...v2.4.5) (2026-09-23)

### Bug Fixes

* correct box-shadow scaling, clipping and inset rendering ([a12e968](https://github.com/yorickshan/html2canvas-pro/commit/a12e968e80e8365437fca549dbf5ed128e8932c3))
* keep CSS transforms when getTransform is unavailable ([fb85d91](https://github.com/yorickshan/html2canvas-pro/commit/fb85d911790a3a339ae74969e50fc76a868eb83a))
* preserve box shadows through effective canvas transforms ([a81ef16](https://github.com/yorickshan/html2canvas-pro/commit/a81ef165d471333bd2f46448ba5dd7091256475c))

## [2.4.4](https://github.com/yorickshan/html2canvas-pro/compare/v2.4.3...v2.4.4) (2026-09-20)

### Bug Fixes

* bound shadow mask displacement inside filter surfaces ([69786e5](https://github.com/yorickshan/html2canvas-pro/commit/69786e536d2e89081677f56a0006739c0365945f))
* composite supported filters and opacity on layer surfaces ([0fe14a9](https://github.com/yorickshan/html2canvas-pro/commit/0fe14a9459c8f1532817ed34392cedaa5c299bce))
* harden filter surfaces and verify native WebKit rendering ([ceaef3c](https://github.com/yorickshan/html2canvas-pro/commit/ceaef3c49675df782588128ba77758ebe456f879))
* rasterize box shadows within bounded filter surfaces ([8d9aebe](https://github.com/yorickshan/html2canvas-pro/commit/8d9aebe434f41a5ee1786b4db43f9ff4bd6642c8))
* **text-renderer:** keep CJK on the alphabetic baseline with letter-spacing ([7710c4b](https://github.com/yorickshan/html2canvas-pro/commit/7710c4b2b605f0e575aaa613a899f99de8ebc7bc))
* wait for cloned demo styles before capture ([c4ed25b](https://github.com/yorickshan/html2canvas-pro/commit/c4ed25b70b955ac94287df6e0deaf01185d9b5a7))

### Performance Improvements

* add reproducible surface and full-capture benchmarks ([288bf60](https://github.com/yorickshan/html2canvas-pro/commit/288bf60a71c6eab2625cd1f1d2c28521e19f8f6c))
* use native layer filters with a verified SVG fallback ([9568fb6](https://github.com/yorickshan/html2canvas-pro/commit/9568fb6b3efbab0e8ce5eaf6c72c779970052a7e))

## [2.4.3](https://github.com/yorickshan/html2canvas-pro/compare/v2.4.2...v2.4.3) (2026-09-13)

### Bug Fixes

* preserve quoted font family names during serialization ([0b8036c](https://github.com/yorickshan/html2canvas-pro/commit/0b8036c6c0a2aa72fda713d47dc3f23240a2e953))

## [2.4.2](https://github.com/yorickshan/html2canvas-pro/compare/v2.4.1...v2.4.2) (2026-09-07)

### Bug Fixes

* remove horizontal seam on radial gradients whose vertical radius exceeds the horizontal one ([a21be92](https://github.com/yorickshan/html2canvas-pro/commit/a21be92034f1320b0e6a85409a4a768205658989))

## [2.4.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.4.0...v2.4.1) (2026-09-01)

### Bug Fixes

* prevent SVG offsets from serialization ([66362ea](https://github.com/yorickshan/html2canvas-pro/commit/66362ea30cfbef4a5980e0bd9f81d72465837067))

## [2.4.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.9...v2.4.0) (2026-08-24)

### Bug Fixes

* **canvas-renderer:** preserve constrained input text ([d8c943a](https://github.com/yorickshan/html2canvas-pro/commit/d8c943a02fd35fdceece7dee4be1775fbc1cba66))
* **document-cloner:** restore scroll after onclone ([ad66343](https://github.com/yorickshan/html2canvas-pro/commit/ad663432f39f0dee1c9be9b36ea0a9ff7443361d))

## [2.3.9](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.8...v2.3.9) (2026-08-18)

### Bug Fixes

* adjust mask rectangle anchoring to prevent inverted inset box-shadow rendering ([67d21ac](https://github.com/yorickshan/html2canvas-pro/commit/67d21ac69d691c0ee78f007bbe218d4f03a3231d))

## [2.3.8](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.7...v2.3.8) (2026-08-14)

### Features

* add white-space property descriptor and implement text wrapping for textareas ([0463ea8](https://github.com/yorickshan/html2canvas-pro/commit/0463ea8f978a109be2e90a31e8c31d5ae65d0a99))
* enable CORS loading for cross-origin images in Cache class ([79fb9c6](https://github.com/yorickshan/html2canvas-pro/commit/79fb9c64441b568d76ae8a678ba04f5ae83dab92))

## [2.3.7](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.6...v2.3.7) (2026-08-13)

### Features

* adjust fieldset bounds to center legend vertically in ElementContainer ([7f95068](https://github.com/yorickshan/html2canvas-pro/commit/7f95068a4cfb5dd2a21cbf2d1e57bcf40c88b723))

## [2.3.6](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.5...v2.3.6) (2026-08-13)

### Features

* add legendBounds handling in ElementContainer and update CanvasRenderer for fieldset borders ([f8878d2](https://github.com/yorickshan/html2canvas-pro/commit/f8878d2c6efa54200c847debb77feb18f24677be))
* enhance DocumentCloner to preserve shadow roots and attributes in custom element clones ([1e7a6db](https://github.com/yorickshan/html2canvas-pro/commit/1e7a6dbf916f9f9f8987f7020585330427462368))

### Bug Fixes

* iterate attributes by index in DocumentCloner ([904fb09](https://github.com/yorickshan/html2canvas-pro/commit/904fb09c85b6cedfa73096a1a8ac2ab62c452d69))

## [2.3.5](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.4...v2.3.5) (2026-08-12)

### Features

* add regression tests for slotted shadow DOM content and improve node parsing logic ([ae86ba9](https://github.com/yorickshan/html2canvas-pro/commit/ae86ba90a3ff151fe056a32ebe5ce24203ba411d))

## [2.3.4](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.3...v2.3.4) (2026-08-12)

### Features

* add regression tests and handling for whitespace-only computed CSS values ([146f373](https://github.com/yorickshan/html2canvas-pro/commit/146f3732bf023c551cf1384955d46b47b823de0e))

## [2.3.3](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.2...v2.3.3) (2026-07-31)

### Features

* implement background-clip: text support and add corresponding tests ([f2c3905](https://github.com/yorickshan/html2canvas-pro/commit/f2c390525784b097464b41934f3a0bdfb8fdcbd2))

## [2.3.2](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.1...v2.3.2) (2026-07-27)

### Bug Fixes

* text baseline shifts down for webfonts, pushing labels out of their box [#222](https://github.com/yorickshan/html2canvas-pro/issues/222) ([54dd84c](https://github.com/yorickshan/html2canvas-pro/commit/54dd84cee15efc104d76e7d70fcdcaab393adcb2))

## [2.3.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.3.0...v2.3.1) (2026-07-22)

## [2.3.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.2.4...v2.3.0) (2026-07-21)

### Features

* enhance length-percentage handling and add tests for document cloning ([e4bb0ae](https://github.com/yorickshan/html2canvas-pro/commit/e4bb0ae1cf71ca2eb6c9cfb210deed680386dcb0))

## [2.2.4](https://github.com/yorickshan/html2canvas-pro/compare/v2.2.3...v2.2.4) (2026-07-13)

### Features

* implement comprehensive drop-shadow parsing in FilterEffect class ([c8ef6e7](https://github.com/yorickshan/html2canvas-pro/commit/c8ef6e74048536cdfcbfe70ef18492c5bfc09b63))

## [2.2.3](https://github.com/yorickshan/html2canvas-pro/compare/v2.2.2...v2.2.3) (2026-07-07)

### Features

* enhance skipCache logic for image descriptors to ensure proper caching behavior ([76224e4](https://github.com/yorickshan/html2canvas-pro/commit/76224e4418bdd4ea3742b66b2cdc9029d1dd9a99))
* implement skipCache flag for image descriptors to ensure side effects run on every render ([5aa7e8c](https://github.com/yorickshan/html2canvas-pro/commit/5aa7e8c72bc2eae7fbb703ddefbce3a1a61b1e88))

## [2.2.2](https://github.com/yorickshan/html2canvas-pro/compare/v2.2.1...v2.2.2) (2026-07-07)

### Bug Fixes

* **#216:** render drop-shadow() via ctx.shadow instead of stripping it ([110b343](https://github.com/yorickshan/html2canvas-pro/commit/110b343dcdcbc591711048a822fbdde5e45d5a1e)), closes [#216](https://github.com/yorickshan/html2canvas-pro/issues/216)

## [2.2.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.2.0...v2.2.1) (2026-06-29)

### Bug Fixes

* **#216:** strip drop-shadow() from ctx.filter to avoid canvas taint ([89ba4fa](https://github.com/yorickshan/html2canvas-pro/commit/89ba4fadabc963fe07b944b6108a1cb3cb09e768)), closes [#216](https://github.com/yorickshan/html2canvas-pro/issues/216)
* **docs:** update DeepWiki link in README for consistency ([af3eeed](https://github.com/yorickshan/html2canvas-pro/commit/af3eeed1253db547b9e63106897ae92580ae6f02))
* parseCache skips image descriptors + forward maxCacheSize to Cache ([f6f6fe7](https://github.com/yorickshan/html2canvas-pro/commit/f6f6fe77d932b9b30ba1b6152b42f44442165339))

## [2.2.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.1.1...v2.2.0) (2026-06-24)

### Features

* add new CSS property descriptors and rendering support ([8a1d414](https://github.com/yorickshan/html2canvas-pro/commit/8a1d41454485d3a2aeddc9a69e0d39ebb0aa236e))
* **Phase2:** add onError callback to Options and ContextOptions ([23c0d4a](https://github.com/yorickshan/html2canvas-pro/commit/23c0d4ac3b65c2e8b3514dc2351e219d691dbea2))
* **Phase4-5:** add onProgress callback and raise coverage threshold ([6018890](https://github.com/yorickshan/html2canvas-pro/commit/6018890f838cfa98beb3cf9853a2af9a4d154bbd))
* **Phase4:** wire onError callback to resource load failures ([0524056](https://github.com/yorickshan/html2canvas-pro/commit/0524056ce6207ee0e91b8af8a1b18e0d56fc1977))

### Bug Fixes

* resolve circular dependency between canvas-renderer and content-renderer ([fd6931f](https://github.com/yorickshan/html2canvas-pro/commit/fd6931f42973930a1eba3b127a7ff47d34af327d))
* resolve CodeQL alerts — new Function and document.write ([1edd953](https://github.com/yorickshan/html2canvas-pro/commit/1edd953574b28c02a8ccb1a3a3f189dadd4a9a55))

### Performance Improvements

* **Phase3:** add LRU pattern cache for linear-gradient backgrounds ([0a82c98](https://github.com/yorickshan/html2canvas-pro/commit/0a82c9872c269387a85e052576bf658177771956))
* **Phase3:** CSS parse cache LRU eviction and background pattern caching ([ec5a8e3](https://github.com/yorickshan/html2canvas-pro/commit/ec5a8e34913b8068b58a7ce7a4116fdc0eee0f26))

## [2.1.1](https://github.com/yorickshan/html2canvas-pro/compare/v2.1.0...v2.1.1) (2026-06-23)

### Features

* add CodeQL workflow for automated code analysis and remove unused dependencies ([12e9551](https://github.com/yorickshan/html2canvas-pro/commit/12e95517e1eb66364228355528d40c8f34748b29))
* enhance version upgrade script for better versioning and changelog generation ([1c28f5e](https://github.com/yorickshan/html2canvas-pro/commit/1c28f5e202a7e38a31b66d425b4e932d75a6cb08))

### Bug Fixes

* add annotation to version tag in release script ([58e8e29](https://github.com/yorickshan/html2canvas-pro/commit/58e8e29e177773ff129eed29b4de24feb599f35b))
* remove deprecated husky v9 bootstrap lines, use pnpm in hooks ([f451783](https://github.com/yorickshan/html2canvas-pro/commit/f4517832074121bba1cfdf1ffd82b7a177a7b361))
* remove unnecessary flag from changelog generation command ([ef7d739](https://github.com/yorickshan/html2canvas-pro/commit/ef7d7392911ea2f1c3053556f0e4f22143ad5e06))
* update bundle size thresholds for warnings in CI workflow ([d934cf0](https://github.com/yorickshan/html2canvas-pro/commit/d934cf0f15669de32c7f9dae3d4a1029aa098585))

## [2.1.0](https://github.com/yorickshan/html2canvas-pro/compare/v2.0.4...v2.1.0) (2026-06-22)

### Features

* add mix-blend-mode CSS property support ([e4ee3b7](https://github.com/yorickshan/html2canvas-pro/commit/e4ee3b76c75254097beadc27c914768ae27e5638)), closes [#123](https://github.com/yorickshan/html2canvas-pro/issues/123)
* Phase 4 API improvements ([c7cd541](https://github.com/yorickshan/html2canvas-pro/commit/c7cd541ac6abf84ae932acf6e47f7a938e9a072c))
* **rendering:** enhance object-fit calculations and add related tests ([aed1547](https://github.com/yorickshan/html2canvas-pro/commit/aed15477b7188eb3917613be3248575d46854ce8))

### Bug Fixes

* add --configPlugin typescript to rollup commands for Node 24 CI compatibility ([3f0c686](https://github.com/yorickshan/html2canvas-pro/commit/3f0c686a296f8f6154f72ae208695646d6f15a8b))
* add --no-git-checks to pnpm publish in CI ([65917f4](https://github.com/yorickshan/html2canvas-pro/commit/65917f41192ef2c2f6dd8fb996c18b3bb0cec625))
* add exports named to rollup output to suppress mixed exports warning ([95ddbec](https://github.com/yorickshan/html2canvas-pro/commit/95ddbec2223122a53c68e997214878de9e8dcf60))
* add packageManager field for pnpm/action-setup in CI ([7ca5f4f](https://github.com/yorickshan/html2canvas-pro/commit/7ca5f4f0ca7cf0bcf8b4559534bff5bfca1dc412))
* correct dependabot package-ecosystem from pnpm to npm ([b6d4001](https://github.com/yorickshan/html2canvas-pro/commit/b6d400101e891425bd3d184d061d4e6701c42aec))
* explicitly list karma plugins instead of using wildcard ([943d2e0](https://github.com/yorickshan/html2canvas-pro/commit/943d2e05ef8997679cd12ff9176ec4a440a42b64))
* extend scroll position fallback to desktop Safari ([b2c0276](https://github.com/yorickshan/html2canvas-pro/commit/b2c027639529d19957aeab0ad5a9933b333c8661))
* post-Phase 5 type fixes and exports cleanup ([8c96dc8](https://github.com/yorickshan/html2canvas-pro/commit/8c96dc8a711af941e8fadb71a3bddcfb94e76f44))
* replace jest-image-snapshot with pixelmatch, remove karma-sauce-launcher ([767db21](https://github.com/yorickshan/html2canvas-pro/commit/767db21bf7cc010f4cfd13612dfddd16b10a6d73))
* replace mkdirp CLI with mkdir -p for CI compatibility ([5619d2b](https://github.com/yorickshan/html2canvas-pro/commit/5619d2be62515c0c2f60771e88286f44b2593e71))
* replace mkdirp with fs.mkdirSync in test server ([eb23651](https://github.com/yorickshan/html2canvas-pro/commit/eb23651c61231440e68e3858dbb4b1f7f13f82f9))
* resolve TS warnings in bounds mock and test server deps ([f317002](https://github.com/yorickshan/html2canvas-pro/commit/f317002a210668518c1f25d22ab0d49e619ed0c4))
* resolve TS warnings in reftest-diff by replacing it.each with for loop ([7f8a80d](https://github.com/yorickshan/html2canvas-pro/commit/7f8a80db24d6fbafd6407a8ee38f078b2ffc8028))
* suppress rollup sourcemap warnings by removing sourceMap from base tsconfig ([fb2006c](https://github.com/yorickshan/html2canvas-pro/commit/fb2006c2127bec6f1e12843eaca4ded8ef3784aa))
* use pnpm-compatible binary calls in build scripts ([0b8b8f9](https://github.com/yorickshan/html2canvas-pro/commit/0b8b8f9fcc99a1d1295912c3e6b91f036e29a44b))

### Performance Improvements

* deferred CSS parsing, TypeDoc, benchmarks ([34e2ae1](https://github.com/yorickshan/html2canvas-pro/commit/34e2ae1ae116e429d226246904df66fddb4f16de))
* Phase 3 performance improvements ([eefd0e3](https://github.com/yorickshan/html2canvas-pro/commit/eefd0e38634181083eef7ec7601a273bb574afd0))
* skip pseudo-element getComputedStyle for void/replaced elements ([d0a99a9](https://github.com/yorickshan/html2canvas-pro/commit/d0a99a90c6fd8002b521794a588e45751a0210c1))

## [2.0.4](https://github.com/yorickshan/html2canvas-pro/compare/v2.0.3...v2.0.4) (2026-05-26)

### Features

* **writing-mode:** implement writing mode support in text rendering and parsing ([a2d8a1c](https://github.com/yorickshan/html2canvas-pro/commit/a2d8a1c3382ec7d45f07a534a634ef5e10291af1))

### Bug Fixes

* **text:** keep range offsets aligned after transform ([494b328](https://github.com/yorickshan/html2canvas-pro/commit/494b328bee5e864683f433a817865473e5293f87))

## [2.0.3](https://github.com/yorickshan/html2canvas-pro/compare/v2.0.1...v2.0.3) (2026-05-23)

### Bug Fixes

* **document-cloner:** ensure correct order for adoptNode() ([58bbe5d](https://github.com/yorickshan/html2canvas-pro/commit/58bbe5dcd80cfc22769863c3a5d6e7b24cf1d142))
* **document-cloner:** use source document baseURI for background-image resolution ([6d1e12a](https://github.com/yorickshan/html2canvas-pro/commit/6d1e12a9e08de48bd8790fce0541f5f594b1a2f5))

## [2.0.1](https://github.com/yorickshan/html2canvas-pro/compare/v1.6.7...v2.0.1) (2026-02-24)

### Features

* add image smoothing control support ([b4d7018](https://github.com/yorickshan/html2canvas-pro/commit/b4d701863a48d66be2a656b0c7d906824a6dbc20))
* add support for clip-path CSS property with various shape functions ([828865f](https://github.com/yorickshan/html2canvas-pro/commit/828865ff38c2723f9548a12f68aaa80c8e7b2b31))

### Bug Fixes

* **dom-normalizer:** replace transforms with identity values ([7b1bccf](https://github.com/yorickshan/html2canvas-pro/commit/7b1bccfaf51237ec329da63b3020e1e4658e3fb5))
* **text-renderer:** fix letter-spacing and CJK baseline offset ([#73](https://github.com/yorickshan/html2canvas-pro/issues/73)) ([3d9d31f](https://github.com/yorickshan/html2canvas-pro/commit/3d9d31fa4a55d71edd9a129975cccb3683591e9f))

## [1.6.7](https://github.com/yorickshan/html2canvas-pro/compare/v1.6.6...v1.6.7) (2026-02-13)

### Bug Fixes

* v1.6.1+ broke my previews after the first shadow-root [#206](https://github.com/yorickshan/html2canvas-pro/issues/206) ([5cc1af9](https://github.com/yorickshan/html2canvas-pro/commit/5cc1af9a0c6c2cd27ac3d28dd67071dfd64bf4da))

## [1.6.6](https://github.com/yorickshan/html2canvas-pro/compare/v1.6.5...v1.6.6) (2026-01-21)

### Bug Fixes

* not support line-clam ([5fffeca](https://github.com/yorickshan/html2canvas-pro/commit/5fffeca3ea5bd2f966836cc2e2b587163fe8a3d4))

## [1.6.5](https://github.com/yorickshan/html2canvas-pro/compare/v1.6.4...v1.6.5) (2026-01-19)

### Features

* iframeContainer ([924e1cc](https://github.com/yorickshan/html2canvas-pro/commit/924e1cc8d7d17601174d009a7cf3e681e28c086c))
* support rotate ([d2fde50](https://github.com/yorickshan/html2canvas-pro/commit/d2fde50caa406700c9723e022db7ed7ab3366a5c))
* text decoration enhancement ([df9c189](https://github.com/yorickshan/html2canvas-pro/commit/df9c189d82e2b1f16a0c4467c70a38efa72ed3e6))
* text-overflow: ellipsis ([5325e7a](https://github.com/yorickshan/html2canvas-pro/commit/5325e7abb444f42ab0b0d8897cbef6c5452faf2d))

## [1.6.4](https://github.com/yorickshan/html2canvas-pro/compare/v1.6.3...v1.6.4) (2026-01-08)

## [1.6.3](https://github.com/yorickshan/html2canvas-pro/compare/v1.6.2...v1.6.3) (2025-12-31)

### Features

* interactive demo ([d5783f8](https://github.com/yorickshan/html2canvas-pro/commit/d5783f8038bb212385f950031a5ba889ad0604ce))

### Bug Fixes

* radial-gradient not support ([5e0e196](https://github.com/yorickshan/html2canvas-pro/commit/5e0e196bf9a99318b7440874364e94e97ad7677c))

## [1.6.2](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.13...v1.6.2) (2025-12-23)

### Features

* calc() in background-position ([14d7f67](https://github.com/yorickshan/html2canvas-pro/commit/14d7f67e318dd4cedcb299ddca1a512982237b93))

### Bug Fixes

* everything in <slot> is not rendered [#108](https://github.com/yorickshan/html2canvas-pro/issues/108) ([d940cb8](https://github.com/yorickshan/html2canvas-pro/commit/d940cb843b6b420787f52429af38bd75d119edc8))
* placeholder padding incorrect render [#92](https://github.com/yorickshan/html2canvas-pro/issues/92) ([b31a1ce](https://github.com/yorickshan/html2canvas-pro/commit/b31a1ce22f02af4bd34dcd18d9aea88598248621))
* text inside inline-flex container not rendering when it's the only child [#137](https://github.com/yorickshan/html2canvas-pro/issues/137) ([11d1be6](https://github.com/yorickshan/html2canvas-pro/commit/11d1be6ff2bfbf4887b9e7baa4e864226003684a))
* text rendered lower than in browser ([667c2cc](https://github.com/yorickshan/html2canvas-pro/commit/667c2cc97802d21094b96ff01595f159d00f7e9d))
* webkit-text-stroke is offseted below when paint-order: stroke fill; is used [#110](https://github.com/yorickshan/html2canvas-pro/issues/110) ([0dbd1f4](https://github.com/yorickshan/html2canvas-pro/commit/0dbd1f4f5a6f0f26d3e6962d403df0dd94c623bf))
* when used with Tailwind, the oklch color is sometimes downgraded to the default black [#134](https://github.com/yorickshan/html2canvas-pro/issues/134) ([21b0672](https://github.com/yorickshan/html2canvas-pro/commit/21b06723e2f543936f58860bb681353d16749288))

## [1.5.13](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.12...v1.5.13) (2025-11-06)

### Bug Fixes

* chrome_138 ignore custom properties ([5e7e132](https://github.com/yorickshan/html2canvas-pro/commit/5e7e13274a4ff6ea71c2ed386b875d08394471e5))

## [1.5.12](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.11...v1.5.12) (2025-10-10)

### Features

* add support for CSS rotate ([ff10bb1](https://github.com/yorickshan/html2canvas-pro/commit/ff10bb1baadec0b384ada9e850d712ac65ad9cc3))

## [1.5.11](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.10...v1.5.11) (2025-05-12)

### Features

* add the `customIsSameOrigin` option to support custom same-origin checks ([dd9ef5e](https://github.com/yorickshan/html2canvas-pro/commit/dd9ef5ebb8439862f597b47c3379e5b6c9f17789))

## [1.5.10](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.8...v1.5.10) (2025-04-27)

### Bug Fixes

* failed to execute 'addColorStop' on 'CanvasGradient' ([f84f057](https://github.com/yorickshan/html2canvas-pro/commit/f84f057ac36aa2f48a5768c10051eaa6311cb663))
* Remove duplicate enum value ([ccaa81d](https://github.com/yorickshan/html2canvas-pro/commit/ccaa81d2103b2ebb1b350e71e7d622aba03a6903))
* Resolve duplicate enum value ([2cf67f9](https://github.com/yorickshan/html2canvas-pro/commit/2cf67f911e9ba3e58c89a67b933b906af8e100a7))
* set font correctly in text input elements ([b0203c0](https://github.com/yorickshan/html2canvas-pro/commit/b0203c041fbdd0c68ba44fa2ddb068cf9f60fc5b))

## [1.5.8](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.7...v1.5.8) (2024-07-22)

### Bug Fixes

* -webkit-text-stroke misaligned with the text ([48e771a](https://github.com/yorickshan/html2canvas-pro/commit/48e771ac906178fb4dfce31e8539894c389d6e44))

## [1.5.7](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.6...v1.5.7) (2024-07-18)

## [1.5.6](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.5...v1.5.6) (2024-07-12)

### Features

* **site:** add logo ([87aae87](https://github.com/yorickshan/html2canvas-pro/commit/87aae87178ddc43f3197a95062fcbb57e8c6888f))

### Bug Fixes

* ts warning ([31f4c6f](https://github.com/yorickshan/html2canvas-pro/commit/31f4c6f73bdf70e8e73ba4895a5dba599a6bd3de))

## [1.5.5](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.4...v1.5.5) (2024-07-09)

### Bug Fixes

* fix error image use transfrom rotate style (Update stacking-context.ts ) [#3153](https://github.com/yorickshan/html2canvas-pro/issues/3153) ([2d9ee18](https://github.com/yorickshan/html2canvas-pro/commit/2d9ee18b53638bce5df304dc471552e394157ecd))
* incorrect typings path ([46c029f](https://github.com/yorickshan/html2canvas-pro/commit/46c029f9f02e1fdf6b62f63b7baf24a485912209))
* vertical text alignment fix [#3151](https://github.com/yorickshan/html2canvas-pro/issues/3151) ([92f6a33](https://github.com/yorickshan/html2canvas-pro/commit/92f6a3391f92da0569e7ec41d3052ecc7a205381))

## [1.5.4](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.3...v1.5.4) (2024-07-08)

### Bug Fixes

* calculateBackgroundRendering may return width or height less than 1 [#2982](https://github.com/yorickshan/html2canvas-pro/issues/2982) ([0b1bdae](https://github.com/yorickshan/html2canvas-pro/commit/0b1bdaed3f5473ce1166632f8850f57b668e6b61))

### Performance Improvements

* migrate from Chromeless to Puppeteer ([25553e3](https://github.com/yorickshan/html2canvas-pro/commit/25553e3e675cf8cb2c08a807da31d0aab0159114))
* remove uglifyjs-webpack-plugin ([53beee8](https://github.com/yorickshan/html2canvas-pro/commit/53beee80659e729e0942b8092ba4e3950b7c72d8))

## [1.5.3](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.2...v1.5.3) (2024-07-04)

### Bug Fixes

* added fix for Firefox issue ([c807c3f](https://github.com/yorickshan/html2canvas-pro/commit/c807c3fed1360a752c8ee5659992b52fcfb02613))

## [1.5.2](https://github.com/yorickshan/html2canvas-pro/compare/v1.5.1...v1.5.2) (2024-07-03)

### Features

* better color() support ([2559164](https://github.com/yorickshan/html2canvas-pro/commit/2559164c9890ea4985ce4cf09d27184da6ee22f8))
* color functions ([1c9ece3](https://github.com/yorickshan/html2canvas-pro/commit/1c9ece3887e229eb69b34a5bb082c059355518e2))
* complete work on relative from colors in the color() function ([ac6e331](https://github.com/yorickshan/html2canvas-pro/commit/ac6e33118be76734ff9b1f5cd92e147babd46548))
* work on relative color support ([88e6aba](https://github.com/yorickshan/html2canvas-pro/commit/88e6abaa47b9c59e49a7bc3c0008849cc365f787))

### Bug Fixes

* color function display-p3 conversion ([b9fd943](https://github.com/yorickshan/html2canvas-pro/commit/b9fd943332a5627a9cd86c62bd6029d461356c14))
* operation is insecure on safari ([71f7c28](https://github.com/yorickshan/html2canvas-pro/commit/71f7c283dfe5a8cd64b39343bc7cec85e3932200))
