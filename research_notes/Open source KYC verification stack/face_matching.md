# Open-source face matching (1:1 selfie vs. ID-document portrait) for commercial KYC — state as of December 2026

Research date: 2026-12-09. Conventions used below:
- "Cited Findings" = something I read on the linked page during this session (most pages were read through an automated fetch-and-summarise tool, so wording marked as a quote is as that tool reported it; re-check the primary page before relying on it legally).
- "Inferences" = my own reasoning, or background knowledge I did NOT re-verify this session (explicitly labelled "unverified background").
- Nothing here is legal advice. Licence conclusions need a lawyer's sign-off before production.

---

## 1. Which open-source projects/models are realistic candidates, and what is the licence of code, weights and training data?

### Takeaway
Almost every high-accuracy open face-recognition model (InsightFace buffalo/antelope packs, ArcFace R100, AdaFace, MagFace-class models) has permissively licensed *code* but weights that are research-only/non-commercial because of the scraped training sets (MS1M, Glint360K, WebFace, VGGFace2, CASIA). The short list of weights with an explicitly permissive licence is: **EdgeFace (BSD-3-Clause, Idiap)**, **AuraFace (Apache-2.0, fal)**, **OpenCV Zoo SFace (Apache-2.0)**, and **dlib's ResNet (CC0/public domain)** — each with either lower accuracy or unresolved training-data provenance.

### Cited Findings

**InsightFace (ArcFace, buffalo_l / buffalo_s / buffalo_m / antelopev2, SCRFD, RetinaFace)**
- README licence section: "The code of InsightFace is released under the MIT License. There is no limitation for both academic and commercial usage." but "The training data containing the annotation (and the models trained with these data) are available for non-commercial research purposes only." and "Both manual-downloading models from our github repo and auto-downloading models with our python-library follow the above license policy (which is for non-commercial research purposes only)." — [InsightFace README](https://github.com/deepinsight/insightface)
- README (update dated 2025-11-24): for open-source recognition models such as buffalo_l "please contact recognition-oss-pack@insightface.ai for licensing"; for inswapper and the InspireFace SDK contact contact@insightface.ai. — [InsightFace README](https://github.com/deepinsight/insightface)
- The README says its recognition training data "includes, but not limited to" cleaned MS1M, VGG2 and CASIA-Webface. — [InsightFace README](https://github.com/deepinsight/insightface)
- Maintenance: actively maintained; newest changelog entry seen was dated 2026-10-03 ("InsightFace 2.1"); ~2,461 commits. — [InsightFace README](https://github.com/deepinsight/insightface)
- Glint360K (used for several InsightFace model-zoo models): "the Glint360K dataset (and the models trained with this dataset) are available for non-commercial research purposes only" (InsightFace README text mirrored with the dataset). — [Academic Torrents Glint360K listing](https://academictorrents.com/details/e5f46ee502b9e76da8cc3a0e4f7c17e4000c7b1e)
- Third-party provenance table: InsightFace ArcFace, SCRFD, age/gender and 2d_106 weights are "non-commercial research only"; "Do not use these six in a commercial product." — [yakhyo/uniface-weights model card](https://huggingface.co/yakhyo/uniface-weights)
- CompreFace (Exadel's self-hosted face API) uses InsightFace models and so "inherits the same non-commercial constraint on the weights". — [Full Stack CV playbook, V. Gupta, last reviewed 2026-04-22](https://fullstackcv.github.io/playbook/face/)

**AdaFace (MSU; successor repo CVLFace)**
- The AdaFace README states that non-commercial research use is free and that commercial use of the AdaFace model requires a licence from Michigan State University (MSU Technologies, msut@msu.edu). — [mk-minchul/AdaFace](https://github.com/mk-minchul/AdaFace)
- Pretrained models: R18 (CASIA-WebFace, VGGFace2, WebFace4M), R50 (CASIA, WebFace4M, MS1MV2), R100 (MS1MV2, MS1MV3, WebFace4M, WebFace12M). — [mk-minchul/AdaFace](https://github.com/mk-minchul/AdaFace)
- The README names CVLFace (github.com/mk-minchul/CVLface) as the "new official repository" (ViT, Swin-ViT, KP-RPE, PartialFC AdaFace). The original repo has only 39 commits. — [mk-minchul/AdaFace](https://github.com/mk-minchul/AdaFace)
- CVLFace Hugging Face mirrors carry an MIT tag but their cards tell users to follow the licence of the training dataset (e.g. WebFace12M). — [CVLFace AdaFace IR101 WebFace4M card](https://huggingface.co/minchul/cvlface_adaface_ir101_webface4m)
- CONFLICT: uniface-weights lists AdaFace weights as "MIT" with no caveat — [uniface-weights](https://huggingface.co/yakhyo/uniface-weights); the Full Stack CV playbook lists AdaFace IR101 as "Non-commercial (trained on WebFace4M)" — [playbook](https://fullstackcv.github.io/playbook/face/); the upstream README (primary source) requires an MSU licence for commercial use — [AdaFace README](https://github.com/mk-minchul/AdaFace). Treat AdaFace weights as NOT commercially usable without an MSU licence.

**EdgeFace (Idiap Research Institute)**
- LICENSE file is BSD 3-Clause, copyright 2024 Idiap Research Institute (A. George, C. Ecabert, H. Otroshi Shahreza, K. Kotwal, S. Marcel); no non-commercial or research-only clause in the text. — [otroshi/edgeface LICENSE](https://raw.githubusercontent.com/otroshi/edgeface/main/LICENSE)
- Sizes and README benchmarks: edgeface_base 18.23 M params / 1398.83 MFLOPs, LFW 99.83, CFP-FP 97.01, AgeDB-30 97.60; edgeface_s_gamma_05 3.65 M / 306 MFLOPs, LFW 99.78, CFP-FP 95.74, AgeDB-30 97.03; edgeface_xs_gamma_06 1.77 M / 154 MFLOPs, LFW 99.73, CFP-FP 94.71, AgeDB 96.08; edgeface_xxs 1.24 M / 94.7 MFLOPs, LFW 99.57, CFP-FP 93.63, AgeDB 94.92. — [otroshi/edgeface](https://github.com/otroshi/edgeface)
- The Idiap Hugging Face card says the weights and alignment code are owned by Idiap, that the original EdgeFace licence covers all weight files and derivative uses, and advises checking compliance before commercial use. — [Idiap/EdgeFace-Base](https://huggingface.co/Idiap/EdgeFace-Base)
- uniface-weights lists EdgeFace as BSD-3-Clause, training data "not stated". — [uniface-weights](https://huggingface.co/yakhyo/uniface-weights)
- Repo is small (18 commits); the README page did not state the training dataset. — [otroshi/edgeface](https://github.com/otroshi/edgeface)

**AuraFace (fal.ai, released 2024-08-26)**
- Model card licence tag: apache-2.0. Training data statement: "AuraFace was trained on a commercial dataset comprising face images from various sources"; trained on "commercially and publicly available data sources to enable its usage in commercial setting"; the dataset "may not extensively cover all ethnicities". ONNX, loadable through the InsightFace library. — [fal/AuraFace-v1 model card](https://huggingface.co/fal/AuraFace-v1)
- Architecture ResNet-100, same architecture and training procedure as ArcFace; authors state it "does not match the performance of the original ArcFace" and that "the efficacy of the model in subject preservation may vary on the basis of ethnicity". — [fal blog post, 2024-08-26](https://huggingface.co/blog/isidentical/auraface)
- Benchmarks (AuraFace vs ArcFace): CFP-FP 95.18 vs 98.87; AgeDB 96.10 vs 98.38; CALFW 94.70 vs 96.10; CPLFW 90.93 vs 93.43; LFW 99.65 (card). No IJB-C or NIST numbers published. — [fal blog](https://huggingface.co/blog/isidentical/auraface); [model card](https://huggingface.co/fal/AuraFace-v1)
- A 2026 repackaging ("librefacerec-l" by LibreYOLO) redistributes AuraFace weights under Apache-2.0 and notes upstream does not disclose training data. — [LibreYOLO/librefacerec-l](https://huggingface.co/LibreYOLO/librefacerec-l)

**SFace (OpenCV Zoo) + YuNet detector**
- "All files in this directory are licensed under Apache 2.0 License." Model contributed by Yaoyao Zhong; ONNX conversion by Chengrui Wang; the files "encode MobileFaceNet instances trained on the SFace loss function". Accuracy from OpenCV's eval tool: 0.9940 (fp32), 0.9942 (block-quantised), 0.9932 (int8). File name is dated 2021dec. The demo uses YuNet for detection with 5-landmark alignment. — [opencv_zoo face_recognition_sface](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)
- The OpenCV Zoo page does not name the training dataset. The upstream SFace research repo has no LICENSE file and its abstract says models were "trained on CASIA-WebFace, VGGFace2, and MS-Celeb-1M databases". — [zhongyy/SFace](https://github.com/zhongyy/SFace)
- YuNet face detector: Apache-2.0 for "weights and code"; AP ~0.87 on WIDER Face Easy; ~30 FPS on a laptop CPU at 320x320. — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)

**dlib (face_recognition ResNet)**
- dlib_face_recognition_resnet_model_v1.dat: author states the model is effectively public domain ("anyone can do whatever they want with these model files"); repo licence CC0-1.0. Trained from scratch on ~3 M images of 7,485 identities, about half from FaceScrub and VGG, the rest scraped from the internet. LFW 0.9938. 29-conv-layer ResNet. — [davisking/dlib-models](https://github.com/davisking/dlib-models)
- shape_predictor_68_face_landmarks.dat was trained on iBUG 300-W, whose licence excludes commercial use; the author says it "can't be used in a commercial product". The 5-point landmark model was trained on the author's own annotated dataset with no such restriction stated. — [davisking/dlib-models](https://github.com/davisking/dlib-models)
- "License is clean: Boost Software License for dlib, MIT for the Python wrapper", but dlib is "not ArcFace-class" and "degrades faster than ArcFace on pose / occlusion / low-quality inputs". — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)

**DeepFace (serengil) wrapper**
- Library is MIT. It wraps external models (VGG-Face, Facenet, OpenFace, DeepFace, DeepID, ArcFace, Dlib, etc.); "Licence types will be inherited if you are going to use those models" and users must check each model's licence for production. Some wrapped models use re-implemented weights rather than the original ones. — [serengil/deepface README](https://github.com/serengil/deepface)
- "the wrapped backbones carry their own (mostly non-commercial) license". — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)

**face-api.js / @vladmandic/face-api / @vladmandic/human (Node.js + browser)**
- @vladmandic/face-api is MIT; its README says it "is completely superseded by the newer library Human"; latest release seen in results was 1.7.14 (09/2024). — [vladmandic/face-api README](https://cdn.jsdelivr.net/gh/vladmandic/face-api@1.7.12/README.md)
- Human runs in browsers (WebGPU/WebGL/WASM/CPU backends) and Node.js (tfjs-node CPU or CUDA, or WASM), Node 14–22 (23 not supported); default face-description model is "HSE FaceRes"; detection via MediaPipe BlazeFace. The README publishes no accuracy or error rates for matching and links out to a separate "License & Usage Restrictions" file that I could not read. — [@vladmandic/human 3.3.6 README](https://cdn.jsdelivr.net/npm/@vladmandic/human@3.3.6/README.md)

**Other permissive entries noted in one provenance table**
- HyperFace (Idiap/HyperFace-50k-StyleGAN, MIT — a recognition model trained on synthetic data), MediaPipe BlazeFace / Face Mesh (Apache-2.0), MiniFASNet anti-spoofing (Apache-2.0), eDifFIQA face-image-quality models (MIT), RetinaFace PyTorch re-implementation (MIT code, trained on WIDER FACE which "is published for non-commercial research use"). General warning: "A permissive repository license does not always carry over to weights." — [uniface-weights](https://huggingface.co/yakhyo/uniface-weights)
- YOLO-face detectors: YOLOv8/v11-Face are AGPL-3.0 via Ultralytics ("Commercial use requires Ultralytics Enterprise License"); YOLOv5-Face is GPL-3.0. — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/); [uniface-weights](https://huggingface.co/yakhyo/uniface-weights)

**Training datasets — status**
- MS-Celeb-1M: removed from Microsoft's site in 2019; original licence permitted only non-commercial research; copies and cleaned derivatives (MS1MV2/V3) still circulate. — [Vice report](https://www.vice.com/en/article/microsoft-deleted-a-facial-recognition-database-but-its-not-dead/); [arXiv 2303.13735, dataset-licence study](https://arxiv.org/pdf/2303.13735)
- VGGFace2 is listed among retracted datasets (with Tiny Images, DukeMTMC, MS-Celeb-1M) following ethics investigations. — [NSF-hosted paper on retracted datasets](https://par.nsf.gov/servlets/purl/10346631)
- CelebA, CASIA-WebFace, VGGFace2: research / non-commercial use only. — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)
- WebFace260M/42M/12M/4M: released to researchers under a licence agreement by its authors, for research use, tied to academic purposes and named applicants. — [face-benchmark.org licence page](https://www.face-benchmark.org/doc/license_agreement_for_webface260m_dataset.pdf)
- MS1M-V2: "the models trained with these data are available for non-commercial research purposes only" (applies to MobileFace/SphereFace re-implementations even where the repo is MIT). — [uniface-weights](https://huggingface.co/yakhyo/uniface-weights)

### Candidate summary table (compiled from the findings above)

| Candidate | Code licence | Weights licence | Training data | Commercial use of weights? | Runtime |
|---|---|---|---|---|---|
| InsightFace buffalo_l / antelopev2 (ArcFace R50/R100 + SCRFD) | MIT | Non-commercial research only | MS1M / Glint360K / WebFace-family (restricted) | No, unless paid licence from InsightFace | ONNX; Python lib |
| AdaFace / CVLFace (IR-101, ViT) | MIT-tagged repo, but README requires MSU licence for commercial use | Follows dataset licence | MS1MV2/V3, WebFace4M/12M | No, unless MSU licence (and dataset problem remains) | PyTorch |
| EdgeFace (Idiap) | BSD-3-Clause | BSD-3-Clause (same LICENSE) | Not stated on repo page | Licence text permits; data provenance unresolved | PyTorch, exportable |
| AuraFace v1 (fal) | — | Apache-2.0 | "commercial dataset" (undisclosed) | Yes per licence; accuracy below ArcFace | ONNX |
| SFace (OpenCV Zoo) | Apache-2.0 | Apache-2.0 | Not stated; upstream paper used CASIA/VGGFace2/MS-Celeb-1M | Licence permits; provenance unresolved | ONNX / OpenCV DNN |
| dlib ResNet v1 | BSL-1.0 | CC0 / public domain | 3 M images, FaceScrub + VGG + scraped | Yes per author; weak accuracy | C++/Python |
| DeepFace | MIT | Inherits each wrapped model | Various (mostly restricted) | Depends on chosen backbone | Python (TF/Keras) |
| @vladmandic/human / face-api | MIT | Separate "usage restrictions" file (not read) | Not documented in README | Unverified | TF.js — Node and browser |

### Inferences
- The only three "modern-ish" embeddings with an explicit permissive licence on the weights file itself are EdgeFace, AuraFace and OpenCV SFace. Of these, only AuraFace makes an affirmative statement that the *training data* was commercially licensed; EdgeFace and SFace have a permissive licence on the artefact but (as far as I could verify) no statement that the underlying data was cleared, and SFace's upstream paper used research-only sets. A cautious legal reading therefore ranks them: AuraFace (clean claim, undisclosed data) > EdgeFace (institutional BSD grant from Idiap, data unstated) > SFace (Apache grant by OpenCV, data probably research-only) > dlib (public-domain grant, scraped data, weak accuracy).
- Whether a non-commercial *dataset* licence legally binds weights trained on it is unsettled; the practical position taken by the model authors (InsightFace, MSU) is that it does, and a KYC company subject to due diligence by banks/regulators should assume counterparties will take the same view.
- Unverified background (not re-checked this session): FaceNet (davidsandberg/facenet, MIT code; weights trained on CASIA-WebFace / VGGFace2; repo dormant for years), MagFace (Apache-2.0 code, MS1MV2-trained weights), TransFace (Alibaba DAMO, MS1MV2/Glint360K-trained weights). All three would fall in the "permissive code, restricted-data weights" bucket and none is a better commercial candidate than those above.
- Unverified background: ONNX models (buffalo_l, AuraFace, SFace, exported EdgeFace) can be run directly from a Node/TypeScript backend via `onnxruntime-node`, so a Python sidecar is optional rather than required; detection (YuNet/SCRFD) plus 5-point alignment would need to be re-implemented in TS or kept in a small Python/OpenCV service.
- Unverified background on hardware: ResNet-100 class embeddings (buffalo_l w600k_r50 is R50; AuraFace is R100) run in roughly 0.1–0.5 s per face on a single modern CPU core and a few ms on a GPU; EdgeFace/MobileFaceNet-class models are roughly 5–20x cheaper. For KYC volumes (one comparison per onboarding) CPU-only inference on ordinary AWS instances is sufficient. The playbook's only sourced figure is that MobileFaceNet is "about 5x faster on CPU than ArcFace R100" — [playbook](https://fullstackcv.github.io/playbook/face/).

### Gaps
- EdgeFace training dataset: not stated on the pages I read (the paper should say; widely believed to be WebFace-family data, which would reintroduce the research-only-data question). Must be checked in the paper/Idiap GitLab before relying on the BSD grant.
- Training data of the OpenCV Zoo SFace model file is not stated by OpenCV.
- AuraFace's "commercial dataset" is undisclosed (size, source, consent basis unknown); no warranty or indemnity from fal was found.
- I could not read the "License & Usage Restrictions" file of @vladmandic/human or the provenance of its "HSE FaceRes" model; no accuracy numbers were found for it.
- I found no genuinely new 2025–2026 open model that is both NIST-grade and permissively licensed including data. Searches surfaced only AuraFace (2024), repackagings of it (LibreFaceRec, 2026) and synthetic-data research models.
- Exact last-commit dates for AdaFace, EdgeFace, SFace repos were not visible via the fetch tool.

---

## 2. Which weights are non-commercial, which are genuinely usable, and does InsightFace sell commercial licences?

### Takeaway
InsightFace does sell commercial licences for its public packs (buffalo_l, buffalo_s/m, antelopev2) through InsightFace AI Technology Limited, delivered as offline ONNX weights, but publishes no price and no licence text; AdaFace likewise requires a paid MSU licence. Genuinely permissive weights today are EdgeFace, AuraFace, OpenCV SFace/YuNet and dlib, with the provenance caveats in section 1.

### Cited Findings
- InsightFace licensing page: "Code is MIT licensed; models require separate commercial licensing." Public pretrained packages "are licensed strictly for non-commercial academic research"; commercial products, SaaS APIs and enterprise deployments need a separate commercial model licence from InsightFace AI Technology Limited. Packages listed: buffalo_l, antelopev2, buffalo_s, buffalo_m and more. — [insightface.ai face-recognition licensing](https://www.insightface.ai/en/solutions/face-recognition-licensing)
- Delivery/terms as described by the vendor: standalone static weight files (e.g. ONNX) with SHA-256 checksums, run "completely offline inside customer-owned servers, private clouds, or embedded devices", no licence server or telemetry, "no proprietary SDK lock-in"; scope "from single-product licenses to enterprise-wide deployment rights with dedicated support". A "data-review & contractual IP indemnification overview" is available only after NDA / corporate email verification. Private evaluation of up to two weeks after a non-binding LOI. — [insightface.ai licensing page](https://www.insightface.ai/en/solutions/face-recognition-licensing)
- Pricing: none published; options are "tailored to your deployment scale and use case". Term (perpetual vs subscription), territory and per-device terms are not stated. Page footer is © 2026; no publication date. — [insightface.ai licensing page](https://www.insightface.ai/en/solutions/face-recognition-licensing)
- Contact addresses: recognition-oss-pack@insightface.ai for buffalo_l-type packs (README, 2025-11-24 update); contact@insightface.ai generally. — [InsightFace README](https://github.com/deepinsight/insightface)
- The vendor says its proprietary models "consistently rank among the top performers" in NIST FRVT but gives no rank, score or date. — [insightface.ai licensing page](https://www.insightface.ai/en/solutions/face-recognition-licensing)
- AdaFace: commercial use requires a licence from Michigan State University (msut@msu.edu). — [AdaFace README](https://github.com/mk-minchul/AdaFace)
- Practitioner guidance (April 2026): "The code is MIT; the weights are not… If you're shipping a product, don't use those weights." Its commercial-safe recommendation is YuNet (detection) + dlib or a managed service (recognition). It quotes managed services (AWS Rekognition etc.) at "roughly $0.001–0.002 per face at volume". — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)
- Explicitly permissive weights: EdgeFace BSD-3-Clause — [LICENSE](https://raw.githubusercontent.com/otroshi/edgeface/main/LICENSE); AuraFace Apache-2.0 — [model card](https://huggingface.co/fal/AuraFace-v1); SFace Apache-2.0 — [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface); dlib ResNet CC0 — [dlib-models](https://github.com/davisking/dlib-models).

### Inferences
- A paid InsightFace licence is the lowest-effort route to ArcFace-class accuracy with a contractual right to use, but the key diligence question is what the licence says about the *training data* (the vendor hints at an indemnification document under NDA). A licence from the model author does not by itself cure third-party data-subject or dataset-owner claims; ask for the indemnity wording and whether the licensed weights are the same public files or retrained on cleared data.
- Using buffalo_l in production without a licence is a clear breach of the stated terms; because the pack is auto-downloaded by the Python library and bundled inside many wrappers (CompreFace, DeepFace's ArcFace/Buffalo options, many Docker images), a small team can end up using it by accident. An explicit weights inventory (file hash to licence) is worth keeping.
- No public price was found, so budget comparison against managed APIs (about $1–2 per 1,000 comparisons per the playbook figure) or commercial SDKs cannot be done from public information.

### Gaps
- No actual InsightFace commercial licence text, price point, or term/territory details are public; all terms above are the vendor's marketing description.
- Whether InsightFace's commercial packs are trained on different (cleared) data than the public packs is not stated.
- MSU's AdaFace licence terms and pricing were not found.

---

## 3. Accuracy evidence: academic benchmarks, NIST FRTE 1:1, and the selfie-vs-ID-document domain gap

### Takeaway
On academic benchmarks restricted-licence models (ArcFace/AdaFace R100) reach about 99.8% LFW and about 97% TAR at FAR 1e-4 on IJB-C, while the permissive ones sit 1–4 points lower on the harder sets; top commercial algorithms on NIST FRTE 1:1 are at 0.06–0.20% FNMR at very low FMR, and I found no current NIST result for any freely downloadable model. For selfie-to-document specifically, DHS's 2024 RIVTD test showed good commercial systems at about 0.2% median FNMR at FMR 1e-4, but with large spread and widespread threshold mis-calibration; no public benchmark of open models on this task was found.

### Cited Findings

**Academic benchmarks**
- AdaFace R100: MS1MV2 — LFW 99.82, CFP-FP 98.49, AgeDB 98.05, IJB-B 95.67, IJB-C 96.89 (TAR at FAR=0.01%); WebFace4M — LFW 99.80, CFP-FP 99.17, AgeDB 97.90, IJB-C 97.39; WebFace12M — CFP-FP 99.26, IJB-C 97.66. — [AdaFace README](https://github.com/mk-minchul/AdaFace)
- ArcFace R100 about 99.8% LFW; MobileFaceNet about 99% LFW and 1–2 points below R100 on clean data; LFW numbers "don't predict real-world performance on your data". — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)
- AuraFace vs ArcFace: CFP-FP 95.18 vs 98.87, AgeDB 96.10 vs 98.38, CALFW 94.70 vs 96.10, CPLFW 90.93 vs 93.43; LFW 99.65. — [fal blog](https://huggingface.co/blog/isidentical/auraface); [model card](https://huggingface.co/fal/AuraFace-v1)
- EdgeFace base: LFW 99.83, CFP-FP 97.01, AgeDB-30 97.60; XS: 99.73 / 94.71 / 96.08. — [EdgeFace README](https://github.com/otroshi/edgeface)
- OpenCV SFace: 0.9940 on OpenCV's eval (benchmark not named on the page). — [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)
- dlib ResNet: LFW 0.9938. — [dlib-models](https://github.com/davisking/dlib-models)

**NIST FRTE (formerly FRVT) 1:1**
- A new FRTE 1:1 report was published 2026-03-30; NIST discontinued running the Visa-Visa benchmark on newly submitted 1:1 algorithms on 2024-03-27 (older results remain listed). — [NIST FRTE 1:1 page (via search snippet; the page itself would not render in my fetch tool)](https://pages.nist.gov/frvt/html/frvt11.html)
- Leaders as reported in August 2026: Visa-Visa 0.06% FNMR (Cloudwalk Moontime, Recognito); Visa-Border 0.14% (QazSmartVision.AI, TrueSight Laboratories); Border-Border 0.16% (Cloudwalk Moontime); Mugshot-Mugshot 0.20% (Paravision, QazSmartVision.AI, TrueSight), with ten more developers at 0.21% (ROC, Innovatrics, Incode, Panasonic, Idemia, Intema-LGL, Sparktek, Recognito, Sensetime, STCON); Kiosk-Border 0.53% (Sparktek), then 3.73% and 3.80%. The author describes accuracy as converging, with hundredths-of-a-percent differences mattering less to buyers than demographics, latency, interoperability and cost. — [Biometric Update, 2026-08-11](https://www.biometricupdate.com/202608/nist-frte-11-shows-facial-verification-accuracy-converging)
- Neurotechnology's own page reports 0.19% FNMR on Visa-Border for its 021 submission versus a best contender at 0.14%. — [Neurotechnology FRTE page (vendor claim)](https://neurotechnology.com/awards-frte-1-to-1-verification.html)
- Open-source lineage on NIST: the WebFace260M paper describes a FRVT submission built from RetinaFace-R50 detection + ArcFace-ResNet-200 trained on WebFace42M (i.e. open *methods* with very large non-public-licence data reached near the top of FRVT in 2021); DeepGlint (InsightFace-affiliated) has been a FRVT participant since 2020. — [WebFace260M paper, arXiv 2103.04098](https://arxiv.org/pdf/2103.04098); [NIST FRVT 1:1 report 2020-03-25](https://pages.nist.gov/frvt/reports/11/frvt_11_report_2020_03_25.pdf)

**Selfie vs. ID-document evidence**
- DocFace+ (Shi & Jain, 2018): a publicly available general matcher (SphereFace) achieved only 59.29 ± 1.55% TAR at FAR 0.1% on an ID-selfie dataset; fine-tuning with their method on ID-selfie pairs raised this to 97.51 ± 0.40%. The authors argue general matchers cannot be applied directly to ID-selfie matching. — [DocFace+, arXiv 1809.05620](https://arxiv.org/abs/1809.05620)
- Earlier cross-domain work on ID-vs-selfie matching for banking exists (2016–2018). — [Cross-Domain Face Verification, arXiv 1611.05755](https://arxiv.org/pdf/1611.05755); [Cross-Domain Deep Face Matching for Real Banking Security Systems, arXiv 1806.07644](https://arxiv.org/pdf/1806.07644)
- AQUAFace (AAAI 2025) targets unconstrained selfie-vs-ID verification, handling age gap and image-quality variation jointly, evaluated on 8 benchmark datasets against state-of-the-art FR models. — [AQUAFace, AAAI 2025](https://ojs.aaai.org/index.php/AAAI/article/download/32165/34320)
- DHS S&T RIVTD Track 2 (selfie-to-document match; reported August 2024): 1,633 volunteers, three phones (iPhone 14, Galaxy S22, Pixel 7), 16 commercial systems accepted as offline Docker containers. All 16 could template selfies; only 13 could template at least half of the ID documents, and only 6 of 16 had document failure-to-extract below 1% (versus 14 of 16 for selfies). Median FNMR about 0.2% at a target FMR of 1 in 10,000; two systems had FNMR above 90%. 4 of 14 systems had random-impostor FMR at least 3x higher than they claimed and 5 were at least 3x lower; with demographically matched impostors 10 systems were more permissive than expected. Only 1 of 16 systems met all benchmarks. — [Biometric Update on DHS RIVTD, 2024-08-23](https://www.biometricupdate.com/202408/dhs-selfie-biometrics-evaluation-for-remote-idv-shows-range-in-performance); programme page: [DHS RIVTD](https://www.dhs.gov/science-and-technology/remote-identity-validation-technology-demonstration)

### Inferences
- The DocFace+ gap (59% to 97%) was measured with a 2017-era baseline and (unverified background) Chinese ID-chip photos; modern margin-loss models trained on millions of identities are far more robust, so the gap today is smaller — but the DHS result that document-side template extraction fails much more often than selfie-side, and that only 1 of 16 *commercial* systems met all targets, shows the document portrait remains the hard part even for vendors.
- NIST Visa-Border (high-quality visa portrait vs. webcam border photo) is the closest NIST category to ID-vs-selfie, but it still overstates real KYC performance: KYC document portraits are re-photographed from a small laminated/printed card with holograms, glare and security patterns, often years old. Expect FNMR several times to an order of magnitude worse than a model's Visa-Border figure on the same threshold.
- Rough positioning (my estimate, not measured): ArcFace/AdaFace R100-class models trained on WebFace/Glint data are within a small factor of mid-table NIST commercial entries; AuraFace/EdgeFace/SFace are meaningfully behind (CFP-FP/AgeDB 2–4 points lower — and AgeDB matters because of document ageing); dlib is a further step down. None of the permissive models has published IJB-C or NIST numbers, which is itself a warning sign for KYC-grade claims.
- A team should build its own evaluation set of real (consented) document-portrait/selfie pairs — a few thousand genuine pairs plus cross-pair impostors, stratified by document type, age gap and demographics — because no public benchmark will predict performance for its document mix.

### Gaps
- I could not load the NIST FRTE 1:1 leaderboard itself (JavaScript-rendered), so I have no first-hand FNMR tables, FMR operating points per dataset, or confirmation of whether any open-source/academic submission (e.g. Idiap, InsightFace under its own name) is currently listed. Unverified background: NIST reports FNMR at FMR=1e-6 for Visa/Visa-Border/Border and 1e-5 for Mugshot/Wild.
- No public, independent 2024–2026 benchmark of open models (buffalo_l, AdaFace, AuraFace, EdgeFace, SFace) on real ID-document-vs-selfie pairs was found. Public ID-selfie datasets are scarce for privacy reasons.
- No engineering write-up from a named KYC company documenting production accuracy of an open-source face matcher was found in this session.
- The AQUAFace paper's numeric results were not extracted.

---

## 4. Demographic bias

### Takeaway
NIST's demographic work shows false-match rates varying by 10x to more than 100x across demographic groups for many algorithms, while false non-match differences are usually below 3x; permissive open models explicitly warn of uneven ethnic coverage, and NIST SP 800-63A-4 (July 2025) now requires each demographic group's error rate to be no more than 25% worse than the overall rate at one fixed threshold.

### Cited Findings
- NISTIR 8280 (FRVT Part 3, 2019): false positive rates "often vary by factors of 10 to beyond 100 times" across demographics; false negatives are more algorithm-specific and vary "often by factors below 3". — [NISTIR 8280](https://nvlpubs.nist.gov/nistpubs/ir/2019/NIST.IR.8280.pdf)
- NIST maintains a FRTE demographics page (last updated 2025-03-05 per search snippet) tabulating false-positive differentials by age, sex and region of birth for 1:1 algorithms, and notes that under-representation of a demographic in training data can produce these score shifts. — [NIST FRTE Demographics](https://pages.nist.gov/frvt/html/frvt_demographics.html)
- August 2026 reporting of NIST's "FMR Max" demographic metric gives best/worst groups as Eastern Europe (0.14%) vs West Africa (30.70%), ages 35–50 vs 65–99, men vs women. The same 30.70% value is reported for three different worst groups, so the figures look like a single worst-case cell or a transcription issue — treat the direction (West African, elderly, female cohorts worst on false matches) as the finding, not the numbers. — [Biometric Update, 2026-08-11](https://www.biometricupdate.com/202608/nist-frte-11-shows-facial-verification-accuracy-converging)
- Academic work has used ArcFace and a public VGGFace2 model as the matchers when isolating the effect of skin tone on accuracy (Krishnapriya et al.), i.e. open models exhibit these differentials too. — [Exploring Causes of Demographic Variations in Face Recognition Accuracy, arXiv 2304.07175](https://arxiv.org/pdf/2304.07175)
- DHS RIVTD: impostors matched on gender, race and similar age raise FMR by roughly 10x versus random impostors; presenters suggested setting an FMR target ten times stricter when demographic data is unavailable. With uncontrolled selfies, more failures-to-extract occurred for males, people over 60 and the darkest skin tones. — [Biometric Update on DHS RIVTD](https://www.biometricupdate.com/202408/dhs-selfie-biometrics-evaluation-for-remote-idv-shows-range-in-performance)
- AuraFace: training set "may not extensively cover all ethnicities"; performance "may vary on the basis of ethnicity". — [fal/AuraFace-v1](https://huggingface.co/fal/AuraFace-v1); [fal blog](https://huggingface.co/blog/isidentical/auraface)
- NIST SP 800-63A-4 (final, July 2025), biometric requirements item 12: "Biometric verification technologies SHALL provide performance for applicants of different demographic types that is no more than 25% worse than the performance for the overall population… The biometric system SHALL be configured with a fixed threshold; it is not feasible to change the threshold for each demographic group. Demographic categories to be considered SHALL include sex, age, and skin tone when these factors affect biometric performance." Item 13: tests SHALL conform to ISO/IEC 19795-1:2021 and ISO/IEC 19795-10:2024. — [NIST SP 800-63A-4](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63A-4.pdf)

### Inferences
- For a worldwide user base, the dominant risk with web-scraped-celebrity-trained open models is elevated *false match* rates within under-represented groups (West/East African, South and East Asian, elderly, women): a threshold calibrated to FMR 1e-4 on a mostly-European test set may deliver 1e-3 or worse within some groups. That is a fraud-acceptance risk, not only a fairness one.
- Published demographic evaluations (RFW-style or NIST) do not exist for AuraFace, EdgeFace or OpenCV SFace as far as I could find; a team adopting them must measure differentials itself, and the 800-63A-4 "no more than 25% worse" rule is a demanding bar that most open models are unlikely to meet out of the box on FMR.
- Calibrating the threshold on same-sex, same-region, similar-age impostor pairs (rather than random pairs) is the practical mitigation suggested by the DHS finding.

### Gaps
- NIST demographic page would not render in my fetch tool; no first-hand per-group factors were extracted. RFW/BFW results for the specific open models were not found.
- No demographic breakdown specific to selfie-vs-document matching for open models exists publicly, to my knowledge.

---

## 5. Engineering around the model: detection/alignment, quality, thresholds and calibration, storage and legal

### Takeaway
The model is the smaller part of the job: a KYC-grade matcher needs a permissively licensed detector and aligner (YuNet or MediaPipe rather than SCRFD/RetinaFace weights), document-side crop and quality gating, a threshold calibrated on the team's own document-selfie data to roughly FMR 1:10,000 or better with FNMR 1:100 or better (the NIST SP 800-63A-4 numbers), demographic testing, and a consent/retention regime for biometric data.

### Cited Findings
- Regulatory benchmark — NIST SP 800-63A-4 (final, July 2025): CSPs using 1:1 comparison "SHALL meet… False match rate: 1:10,000 or better; False non-match rate: 1:100 or better". Also: explicit informed consent and a stored consent record; publicly documented deletion process and default retention period; periodic independent testing of recognition and attack-detection algorithms including across demographic groups; assessment "in conditions that are substantially similar to the operational environment and user base"; public availability of performance results; a dedicated section (3.14) on digital injection prevention and forged media detection. — [NIST SP 800-63A-4](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63A-4.pdf)
- DHS RIVTD used FMR 1:10,000 as the target and a 1% FNMR benchmark, and found that setting thresholds from FMR targets was a challenge for most *commercial* systems (4 of 14 at least 3x too permissive on random impostors; 10 too permissive on demographically matched impostors). — [Biometric Update on DHS RIVTD](https://www.biometricupdate.com/202408/dhs-selfie-biometrics-evaluation-for-remote-idv-shows-range-in-performance)
- Document-side extraction is the weak link: only 6 of 16 systems had document failure-to-extract below 1%, and it varied by phone (iPhones produced lower document FTXR than Samsung). — [Biometric Update on DHS RIVTD](https://www.biometricupdate.com/202408/dhs-selfie-biometrics-evaluation-for-remote-idv-shows-range-in-performance)
- Detection/alignment with clean licences: YuNet (Apache-2.0 weights and code), MediaPipe face detection (Apache-2.0), 5-point similarity-transform alignment. SCRFD/RetinaFace weights from InsightFace are non-commercial; WIDER FACE (the usual detector training set) "is published for non-commercial research use"; dlib's 68-point landmark model is not commercially usable (use the 5-point one). — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/); [uniface-weights](https://huggingface.co/yakhyo/uniface-weights); [dlib-models](https://github.com/davisking/dlib-models)
- Thresholds are model-specific and must be tuned locally: commonly quoted starting points are about 0.60 cosine similarity for ArcFace and about 0.55 for AdaFace, but "Tune for your camera + lighting + subject distribution. Don't copy numbers." — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)
- Permissively licensed supporting models exist for face image quality (eDifFIQA, MIT) and passive anti-spoofing (MiniFASNet / Silent-Face-Anti-Spoofing, Apache-2.0); the playbook rates Silent-Face as "good enough for low-stakes product demos" and recommends a managed service for production liveness. — [uniface-weights](https://huggingface.co/yakhyo/uniface-weights); [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/)
- For 1:1 use no vector index is needed; for later deduplication (1:N), numpy is fine below about 50K vectors, FAISS for 50K–10M, pgvector for multi-tenant. 800-63A-4 requires manual review before declining enrolment on a 1:N hit and FPIR of 1:1,000 or better. — [Full Stack CV playbook](https://fullstackcv.github.io/playbook/face/); [NIST SP 800-63A-4](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63A-4.pdf)

### Inferences
- Suggested pipeline (my synthesis): (1) detect and crop the portrait on the document image — ideally using the document-layout step of the OCR/document pipeline, falling back to a face detector tolerant of small faces; (2) detect the largest face in the selfie; (3) 5-point alignment to 112x112; (4) quality gates on both (minimum inter-eye distance — document portraits are often under 60 px between the eyes — blur, glare/hologram occlusion, pose, a FIQA score); (5) embed both, cosine similarity; (6) three-band decision: auto-pass, manual review, fail. A manual-review band is essential because the document-portrait score distribution is much wider than selfie-vs-selfie.
- Calibration method: gather consented genuine pairs from the real flow; build impostor pairs by cross-pairing *within* sex/age-band/region; pick the threshold where within-group FMR is at most 1e-4 (or 1e-5 to follow the DHS "10x stricter" rule of thumb), then read off FNMR; re-calibrate whenever the model, detector, alignment or capture UX changes. Thresholds are not transferable between models (AuraFace, EdgeFace and SFace all have different score distributions) nor between selfie-selfie and selfie-document domains.
- Document-specific pre-processing that tends to help (general practice, unverified this session): super-resolving or at least not down-sampling the portrait crop, taking the best of several video frames to dodge hologram glare, and, where available, using the NFC chip portrait (ICAO 9303 DG2) instead of the printed one, which removes most of the domain gap.
- Legal, high level (unverified background, not fetched this session): face embeddings used to verify identity are biometric data — "special category" under GDPR/UK GDPR Art. 9 (explicit consent or another Art. 9(2) basis, a DPIA is expected), covered by Illinois BIPA (written release, published retention schedule, private right of action with statutory damages), Texas CUBI and Washington law, and by analogous regimes elsewhere (e.g. Brazil LGPD sensitive data, India DPDP). Under the EU AI Act, biometric *verification* (1:1, confirming a claimed identity) is carved out of the high-risk "remote biometric identification" category, but 1:N deduplication may not be. Design consequence: store the minimum (ideally only the decision, score, model version and threshold; delete embeddings and crops after the retention window required by AML rules), encrypt templates, and version templates per model since embeddings are not portable between models.
- Self-hosting an open model means the team itself becomes the party that must produce the independent test results, demographic analysis and public performance summary that 800-63A-4 asks of CSPs; with a commercial vendor these come with the product (e.g. NIST FRTE and iBeta reports).

### Gaps
- No fetched source for the GDPR/BIPA/AI Act statements above; they are background knowledge and should be checked by the legal/compliance researcher.
- I found no authoritative public figure for typical production KYC thresholds beyond the 800-63A-4 / DHS 1:10,000 FMR and 1% FNMR targets; vendors do not publish theirs.
- Liveness/presentation-attack and injection-attack detection are out of scope here but are mandatory companions; open options were not evaluated in depth.

---

## 6. Could a small team train or fine-tune its own model on commercially licensed data?

### Takeaway
Technically yes — the training code (InsightFace arcface_torch / Partial FC under MIT) is free — but the binding constraint is legally clean data at scale: the only public example (AuraFace, trained on a "commercial dataset") lands 1.5–4 points behind ArcFace on harder benchmarks, and synthetic-data training in 2025 research is approaching CASIA-WebFace-level accuracy (roughly 0.5 M real images), not WebFace42M/Glint360K-level.

### Cited Findings
- InsightFace's *code* (including recognition training code) is MIT with "no limitation for both academic and commercial usage"; only the data and models trained on it are restricted. — [InsightFace README](https://github.com/deepinsight/insightface)
- AuraFace is an existing proof of the approach: ResNet-100 with the ArcFace recipe on commercially sourced data; the authors attribute the remaining gap to "the significant size difference between the training data". — [fal blog](https://huggingface.co/blog/isidentical/auraface)
- Scale that top entries use: a NIST-FRVT-leading system in 2021 was ArcFace-ResNet-200 trained on WebFace42M (42 M images). — [WebFace260M paper](https://arxiv.org/pdf/2103.04098)
- Synthetic training data (2025 studies): DigiFace-1M-trained models score about 95.4 on LFW but about 79 on harder sets, an average gap of about 11 points to CASIA-WebFace, with images that "often appear cartoonish"; HyperFace reaches 90.25% average, 4.49 points below CASIA-WebFace. — [Comparative study of synthetic face data, arXiv 2512.05928](https://arxiv.org/html/2512.05928v1)
- Vec2Face+ reports 93.89% average accuracy on five real test sets with its 10K-identity set and claims its 4M/12M-image sets exceed CASIA-WebFace, though gaps remain on harder sets (e.g. Hadrian). — [Vec2Face+, arXiv 2507.17192](https://arxiv.org/html/2507.17192v2)
- A 2025 paper reports that newer generators (MorphFace, CemiFace, Vec2Face, VariFace) "now support training pipelines whose recognition performance matches, and in some cases exceeds" real-data training, and catalogues 25 synthetic FR datasets. — [Beyond Real Faces, arXiv 2510.17372](https://arxiv.org/html/2510.17372v1)
- Idiap publishes an MIT-licensed recognition model trained on its synthetic HyperFace data (HyperFace-50k-StyleGAN). — [uniface-weights](https://huggingface.co/yakhyo/uniface-weights)
- Domain fine-tuning works: fine-tuning on real ID-selfie pairs lifted TAR at FAR 0.1% from 59.29% to 97.51% in DocFace+. — [DocFace+](https://arxiv.org/abs/1809.05620)

### Inferences
- "Matches real data" claims in synthetic-FR papers are relative to CASIA-WebFace-scale baselines (about 10K identities / 0.5 M images), which is far below what ArcFace-R100/Glint360K models, let alone NIST leaders, are trained on. A purely synthetic model in late 2026 should be expected to land near AuraFace/EdgeFace-level, not buffalo_l-level.
- Synthetic data is not automatically licence-clean: the generators (StyleGAN/diffusion models) are themselves trained on FFHQ/WebFace-type scraped data, and many synthetic datasets (unverified background: e.g. DigiFace-1M from Microsoft) are released for non-commercial research only. Each dataset's licence must be read individually; I did not verify any of them this session.
- Most realistic path for a small team (my recommendation): do not train from scratch. Start from a permissively licensed backbone (AuraFace R100 or EdgeFace), and *fine-tune and calibrate on the team's own consented document-selfie pairs* collected in the product (with explicit consent for model improvement, which is a separate purpose from verification under GDPR). DocFace+ indicates this is where the largest task-specific gain lies. Requirements: tens of thousands of genuine pairs to fine-tune safely (a few thousand suffice for threshold calibration only); a single 24 GB GPU for days rather than a cluster; an ML engineer with metric-learning experience; a held-out evaluation set stratified by demographics and document type; and a regression-test and re-calibration process on each model change.
- Training from scratch to ArcFace-class accuracy would need millions of images across at least 100K consented identities (purchased/licensed datasets), multi-GPU training with Partial FC, and substantial data cleaning — realistic for a funded vendor, not for a small KYC product team. Buying an InsightFace commercial licence or a commercial SDK is the cheaper way to that accuracy tier.
- Note the AdaFace method itself carries MSU's commercial-licence requirement; ArcFace/CosFace-style losses via the MIT InsightFace code are the safer choice for self-training.

### Gaps
- Licence terms of specific synthetic datasets (DigiFace-1M, Vec2Face/VFace, HyperFace, CemiFace, FRCSyn sets) were not verified.
- No price or vendor list for commercially licensed, consented real face datasets was researched.
- No public account of a small team's cost/time to fine-tune a face model for ID-selfie matching was found; the resource estimates above are my own.
