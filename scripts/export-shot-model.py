# Converts TransNetV2 (Soucek & Lokoc, MIT licence; PyTorch port `transnetv2-pytorch` 1.0.5, MIT) to ONNX.
# Called by scripts/install-vision-models.mjs: python export-shot-model.py <folder with transnetv2_pytorch/> <out.onnx>
# Input: frames [1, 100, 27, 48, 3] uint8 RGB at the video's own frame rate. Outputs: cut [100] and transition [100],
# the probability that each frame is a shot boundary (the authors keep frames 25..74 of each window, step 50).
import sys

import torch
import torch.nn as nn

sys.path.insert(0, sys.argv[1])
from transnetv2_pytorch.transnetv2_pytorch import TransNetV2  # noqa: E402

model = TransNetV2(device="cpu")
model._load_pretrained_weights()
model.eval()


class Probabilities(nn.Module):
    def __init__(self, inner):
        super().__init__()
        self.inner = inner

    def forward(self, frames):
        one_hot, many_hot = self.inner(frames)
        return torch.sigmoid(one_hot)[0, :, 0], torch.sigmoid(many_hot["many_hot"])[0, :, 0]


wrapped = Probabilities(model).eval()
example = (torch.rand(1, 100, 27, 48, 3) * 255).to(torch.uint8)
torch.onnx.export(wrapped, (example,), sys.argv[2], dynamo=False, input_names=["frames"], output_names=["cut", "transition"], opset_version=17)
print(f"exported {sys.argv[2]}")
