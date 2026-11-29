# AI models in the product

Rule (Waleed): only models free for commercial use. The GitHub check
`node scripts/licence-gate.mjs models` fails if a model file in
`desktop/models/` or a model the app downloads is not listed here.
Add a row (file, licence, source, what it does) before adding a model.

| File | Licence | Source | Used for |
|---|---|---|---|
| `face_detection_yunet_2023mar.onnx` | MIT | OpenCV Zoo, https://github.com/opencv/opencv_zoo | Finds faces in a photo (on the school's computer) |
| `face_recognition_sface_2021dec.onnx` | Apache-2.0 (weights); training-data licence still to check, Later L-13 | OpenCV Zoo, https://github.com/opencv/opencv_zoo | Older face recogniser, used until AuraFace has downloaded |
| `https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx` (saved as `auraface_glintr100.onnx`) | Apache-2.0 | fal AuraFace v1, https://huggingface.co/fal/AuraFace-v1 | Face recogniser (downloaded once on first run, about 250 MB) |
| `face_landmarks_detector.onnx` | Apache-2.0 | Google MediaPipe Face Landmarker V2 (model card "MediaPipe Face Mesh V2"), https://github.com/google-ai-edge/mediapipe | Eyes open, turned away (best-photo picking) |
| `face_blendshapes.onnx` | Apache-2.0 | Google MediaPipe Blendshape V2 (model card "Blendshape V2"), https://github.com/google-ai-edge/mediapipe | Smile and eyes closed (best-photo picking) |

Cloud AI (not shipped, called by the website): Google Gemini through its API (paid tier before selling; see the final plan).
More detail per model: `desktop/models/README.md`.
