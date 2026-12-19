# Official model-selection marks

The selector always names the vendor. Artwork identifies the provider of a listed model. All marks belong to their owners. Sci-Station is independent of these providers. It never downloads images when the picker opens.

## Public builds

Only two first-party images are in the source distribution. Each matches the original blob from the indicated upstream revision. The [public checksums](SHA256SUMS) cover both. Licenses for the file contents do not transfer trademark rights.

- [DeepSeek ICON.svg](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/a3d6f4e3476e1321ebfb5acb024b5852a96510e5/docs/_logo%20svg/ICON.svg) is stored as `deepseek.svg` with the repository's [CC0 dedication](DeepSeek-CC0.txt). Use it only to identify integrated DeepSeek models or APIs, subject to the [developer guidance](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/a3d6f4e3476e1321ebfb5acb024b5852a96510e5/docs/_logo%20svg/guidelines.md).
- [Mistral Common documentation icon](https://github.com/mistralai/mistral-common/blob/c248fdd74e853aef67227b1e5c542168c2f6fb8a/docs/assets/logo_favicon.png) is stored as `mistral.png`. Copyright 2024 Mistral AI. The [Apache License 2.0](Mistral-Apache-2.0.txt) accompanies the unchanged file. Keep the use descriptive and follow the [brand guidance](https://mistral.ai/brand/).

## Optional local images

The other images listed below were retrieved for local review only. Their bytes are excluded from Git. The [local checksums](LOCAL-SHA256SUMS) let a source build recognize an exact copy when available. Keep the original proportions and clear space. Do not include a private build or optional files in a public distribution.

## Brand and model matching

| Vendor group | Model or product labels | Selector artwork |
| --- | --- | --- |
| OpenAI | GPT, Codex | OpenAI Blossom in the group header. The color Codex app icon is available for a Codex product row. |
| Anthropic | Claude | Anthropic symbol in the group header and Claude Spark where the product is shown. |
| Google | Gemini | Official Google Gemini Spark. |
| Z.ai | GLM | Official Z.ai developer-documentation mark. |

A gateway or CLI source may serve another vendor's model. These mappings apply when the catalog identifies the listed model family. A model without a verified vendor can use a text label.

## Source files

| Local file | Exact vendor release or source asset |
| --- | --- |
| `openai-light.svg` | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_Black.svg` from [OpenAI Logos ZIP](https://assets.ctfassets.net/kftzwdyauwt9/1HZOG40P2AQ264b9J2jklX/c16adce3ceff2f2c98669a1c5e100dd9/OpenAI-logos.zip) |
| `openai-dark.svg` | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_White.svg` from [OpenAI Logos ZIP](https://assets.ctfassets.net/kftzwdyauwt9/1HZOG40P2AQ264b9J2jklX/c16adce3ceff2f2c98669a1c5e100dd9/OpenAI-logos.zip) |
| `codex-product.png` | 816 × 816 full-color product icon from the official Codex page asset data. [Product page](https://openai.com/codex/), [original PNG](https://images.ctfassets.net/kftzwdyauwt9/YgXvGzKvVcDvpJGOFyroe/777616dd860276400c9c955688dce373/codex-app.png.png) |
| `anthropic-light.svg` | `Anthropic logos/2 Anthropic symbol/SVG/Anthropic symbol - Slate.svg` from the [Anthropic press kit](https://www.anthropic.com/press-kit) |
| `anthropic-dark.svg` | `Anthropic logos/2 Anthropic symbol/SVG/Anthropic symbol - Ivory.svg` from the [Anthropic press kit](https://www.anthropic.com/press-kit) |
| `claude.svg` | `Claude logos/3 Claude Spark/SVG/Claude Spark - Clay.svg` from the [Anthropic press kit](https://www.anthropic.com/press-kit) |
| `gemini.png` | Official 512 × 512 Gemini Spark file from the product page's square-logo metadata. [Product page](https://gemini.google.com/), [Google CDN PNG](https://www.gstatic.com/lamda/images/gemini_sparkle_4g_512_lt_f94943af3be039176192d.png) |
| `zai-light.svg` | Z.ai developer documentation navigation mark for light backgrounds. [Official documentation](https://docs.z.ai/guides/overview/quick-start), [SVG](https://mintcdn.com/zhipu-32152247/B_E8wI-eiNa1QlPV/logo/dark.svg?fit=max&auto=format&n=B_E8wI-eiNa1QlPV&q=85&s=75deefa9dea5bdbc84d4da68885c267f) |
| `zai-dark.svg` | Z.ai developer documentation navigation mark for dark backgrounds. [Official documentation](https://docs.z.ai/guides/overview/quick-start), [SVG](https://mintcdn.com/zhipu-32152247/B_E8wI-eiNa1QlPV/logo/light.svg?fit=max&auto=format&n=B_E8wI-eiNa1QlPV&q=85&s=c1ecf1af358fa8eeab8c06052337f8f6) |

The source archives below were downloaded to obtain their original SVG entries. The archive itself is unnecessary for preview rendering.

| Source archive | SHA-256 |
| --- | --- |
| OpenAI Logos ZIP | `d47eeb3df0690c346c865255ea8f254998b1eaad295b8dd37645001b2c29d521` |
| Codex Logos ZIP | `bcc5ae83a178a16f1a38e6f494bc53df98af9de629ea5c13f25a084a70be1f6e` |
| Anthropic press kit | `c68ac92df86c825f95177e24016fcc9a8863a3fd4ca344fe6f0700b2c1e07151` |

The optional assets are identified in [LOCAL-SHA256SUMS](LOCAL-SHA256SUMS).

## Scope

The existing Sci-Station CLI inventory documents several third-party-distributed or CLI-specific marks. The selector uses the first-party files above for the listed model vendors and products. The model chooser can retain visible text for any other catalog result. Provenance was verified for private review, with no assertion of a redistribution license or permission for external promotion. [OpenAI brand guidelines and usage terms](https://openai.com/brand/#usage-terms), [Anthropic newsroom and press kit](https://www.anthropic.com/news).

## Additional official model vendor marks

Verified 2026-12-18. The SVGs and PNG below are exact copies of the vendors' original file bytes. Preserve their aspect ratios and built-in clear space. The files work as local images and use no external resources when displayed.

| Model chooser vendor | Local asset | Source and display |
| --- | --- | --- |
| DeepSeek | `deepseek.svg` | The blue company whale from DeepSeek's developer brand collection. The same file works on both themes. DeepSeek's guidance covers applications that actually integrate DeepSeek models or APIs. [Developer brand guidelines](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/main/docs/_logo%20svg/guidelines.md), [pinned SVG](https://raw.githubusercontent.com/deepseek-ai/awesome-deepseek-integration/a3d6f4e3476e1321ebfb5acb024b5852a96510e5/docs/_logo%20svg/ICON.svg). |
| Mistral AI | `mistral.png` | The 537 × 537 transparent color company emblem served by Mistral's own developer documentation. Both themes can use the same PNG. The brand page recommends the gradient. Its downloadable image endpoint returned HTTP 403, so the documentation favicon supplies the official company emblem. [Brand page](https://mistral.ai/brand/), [official docs configuration](https://github.com/mistralai/mistral-common/blob/main/mkdocs.yml), [original PNG](https://mistralai.github.io/mistral-common/assets/logo_favicon.png). |
| SpaceX Super Intelligence, developer of Grok | `spacexsi-light.svg`, `spacexsi-dark.svg` | Current black and white company symbols, respectively. The `x.ai` homepage directs to the SpaceX Super Intelligence site. The files are the original `spacex-symbol-black.svg` and `spacex-symbol-white.svg` from its official ZIP. A 24 px image box retains only about 11 px of visible symbol because the archive includes clear space. Keep the vendor text visible. [Official x.ai redirect](https://x.ai/), [brand page](https://spacexsi.com/brand), [usage terms](https://spacexsi.com/legal/brand-guidelines), [SVG archive](https://spacexsi.com/images/brand/spacex-logos-svg.zip). |

The SpaceX Super Intelligence ZIP SHA-256 is `b1a84a3f4182110625b0a419a977a602d53b2404f045a42bce04f0e7fdfdae01`. This mark is local only.

## Labels without bundled artwork

| Vendor | Official source and applicable boundary |
| --- | --- |
| Alibaba / Qwen | Alibaba Group's corporate logo downloads are for accredited media editorial use, with written permission required for other uses. Alibaba Cloud's product terms restrict reproduction and downloading of service content, and Qwen Studio's terms reserve use of the associated brand marks. [Alibaba Group logo library](https://home.alibabagroup.com/en-US/resource-logos), [Alibaba Cloud product terms](https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-product-terms-of-service-v-3-8-0), [Qwen Studio terms](https://qwen.ai/termsservice). |
| Moonshot AI / Kimi | The Moonshot AI company site links to its Kimi brand manual. The manual's download requires accepting usage terms, which limit authorization to media reporting, news publicity, and noncommercial display. The product or CLI logo provides no basis here for bundling a corporate mark. [Moonshot AI](https://www.moonshot.cn/), [Kimi brand manual](https://www.kimi.com/resources/kimi-brand), [Kimi logo usage terms](https://www.kimi.com/zh-cn/policies/logo-usage-terms). |
| Meta / Llama | The official company brand center requires approval for all Meta logo uses and asks downloaders to accept the terms. This entry retains the vendor text. [Meta company brand center](https://www.meta.com/brand/resources/meta/company-brand/). |
