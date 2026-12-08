# Third-party notices

MixTape is licensed under the GNU General Public License v3.0 or later (see `LICENSE`). It is built on, ships with, or downloads the following parts, each under its own licence.

## Shipped with MixTape

| Part | Licence | Source |
|---|---|---|
| Electron (includes Chromium and Node.js) | MIT; Chromium's own notices are in `LICENSES.chromium.html` next to the app | https://github.com/electron/electron |
| FFmpeg (ffmpeg.exe, ffprobe.exe), gyan.dev "essentials" build | GPL v3 (built with `--enable-gpl --enable-version3`) | Source: https://github.com/FFmpeg/FFmpeg (the exact commit is in `ffmpeg/README.txt`). Build: https://www.gyan.dev/ffmpeg/builds/ |
| three.js | MIT | https://github.com/mrdoob/three.js |
| ONNX Runtime (onnxruntime-node, onnxruntime-common) | MIT | https://github.com/microsoft/onnxruntime |
| adm-zip | MIT | https://github.com/cthackers/adm-zip |
| global-agent | BSD-3-Clause | https://github.com/gajus/global-agent |
| semver | ISC | https://github.com/npm/node-semver |
| define-data-property, define-properties, es-define-property, es-errors, escape-string-regexp, globalthis, gopd, has-property-descriptors, matcher, object-keys, serialize-error | MIT | npm |
| type-fest | MIT or CC0-1.0 | npm |

## Downloaded by the app when you choose them (not shipped)

| Part | Used for | Licence | Source |
|---|---|---|---|
| Beat This! small0 (ONNX conversion) | AI beat detection | MIT (code and weights) | https://github.com/CPJKU/beat_this, converted at https://huggingface.co/ashudesai/songbird-models |
| ToonOut (BiRefNet fine-tune, ONNX) | Background removal, the default model | MIT | https://huggingface.co/joelseytre/toonout, converted at https://huggingface.co/sprited/birefnet-toonout-onnx |
| Segment Anything 2.1 small (ONNX) | Click select | Apache 2.0 | https://github.com/facebookresearch/sam2, converted at https://huggingface.co/vietanhdev/segment-anything-2.1-onnx-models |
| U2-Net, U2-Net small, U2-Net human seg, Silueta | Background removal | The upstream code is Apache 2.0; **no licence is stated for the weights** | https://github.com/xuebinqin/U-2-Net, distributed by https://github.com/danielgatis/rembg (MIT) |
| ISNet general use | Background removal | The upstream code is Apache 2.0; **no licence is stated for the weights** | https://github.com/xuebinqin/DIS, distributed by https://github.com/danielgatis/rembg (MIT) |
| rife-ncnn-vulkan | AI frame interpolation | MIT | https://github.com/nihui/rife-ncnn-vulkan |
| Real-ESRGAN (realesrgan-ncnn-vulkan) | AI upscaling | BSD-3-Clause | https://github.com/xinntao/Real-ESRGAN |

The models marked "no licence stated for the weights" are labelled as community models inside the app. Their code is freely licensed, but their authors never said what licence covers the trained weights.

## Video encoding

The bundled FFmpeg includes H.264 (x264) and H.265 (x265) encoders. These formats are covered by patent pools in some countries. MixTape does not grant any patent licence.
