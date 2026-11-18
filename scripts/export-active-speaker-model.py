# Converts the LR-ASD active speaker model (https://github.com/Junhua-Liao/LR-ASD, MIT licence) to one ONNX file.
# Called by scripts/install-active-speaker-model.mjs: python export-active-speaker-model.py <lr-asd folder> <weights> <out.onnx>
# Inputs of the ONNX model: audio [1, 4T, 13] (MFCC, 100 rows a second) and video [1, T, 112, 112] (grey mouth crops,
# 0-255, 25 fps). Output: score [T], the talking logit of every frame (above 0: talking).
import sys

import torch
import torch.nn as nn

source, weights, out = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, source)
from model.Model import ASD_Model  # noqa: E402


class ActiveSpeaker(nn.Module):
    def __init__(self):
        super().__init__()
        self.model = ASD_Model()
        self.fc = nn.Linear(128, 2)  # lossAV.FC of the original training code

    def forward(self, audio, video):
        a = self.model.forward_audio_frontend(audio)
        v = self.model.forward_visual_frontend(video)
        return self.fc(self.model.forward_audio_visual_backend(a, v))[:, 1]


model = ActiveSpeaker()
state = torch.load(weights, map_location="cpu")
own = model.state_dict()
loaded = 0
for key, value in state.items():
    name = key.replace("module.", "").replace("lossAV.FC.", "fc.")
    if name in own and own[name].shape == value.shape:
        own[name].copy_(value)
        loaded += 1
if loaded != len(own):
    raise SystemExit(f"Only {loaded} of {len(own)} weights matched the model")
model.load_state_dict(own)
model.eval()

audio, video = torch.randn(1, 200, 13) * 10, torch.rand(1, 50, 112, 112) * 255
with torch.no_grad():
    before = model(audio, video)
# MaxPool3d applied to the 4-D audio tensor pools only its last axis; the equivalent 2-D pool is valid ONNX.
for name in ["pool1", "pool2"]:
    setattr(model.model.audioEncoder, name, nn.MaxPool2d(kernel_size=(1, 3), stride=(1, 2), padding=(0, 1)))
with torch.no_grad():
    after = model(audio, video)
if float((before - after).abs().max()) > 1e-5:
    raise SystemExit("The audio pooling replacement changed the model's output")

torch.onnx.export(model, (torch.zeros(1, 100, 13), torch.zeros(1, 25, 112, 112)), out, dynamo=False,
                  input_names=["audio", "video"], output_names=["score"],
                  dynamic_axes={"audio": {1: "rows"}, "video": {1: "frames"}, "score": {0: "frames"}}, opset_version=17)
print(f"exported {out}")
