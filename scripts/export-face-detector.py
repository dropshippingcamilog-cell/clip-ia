# YuNet (OpenCV Zoo, MIT) ships with a fixed 640x640 input, but the network itself is fully convolutional (its reshapes
# use -1 and its upsampling a scale): OpenCV resizes it at run time. ONNX Runtime cannot, so this frees the height and
# width of the input and drops the stored intermediate shapes. Any size that is a multiple of 32 then works.
# Called by scripts/install-vision-models.mjs: python export-face-detector.py <in.onnx> <out.onnx>
import sys

import onnx

model = onnx.load(sys.argv[1])
dims = model.graph.input[0].type.tensor_type.shape.dim
dims[2].ClearField("dim_value")
dims[2].dim_param = "height"
dims[3].ClearField("dim_value")
dims[3].dim_param = "width"
for output in model.graph.output:
    for index, dim in enumerate(output.type.tensor_type.shape.dim):
        if index == 1:
            dim.ClearField("dim_value")
            dim.dim_param = "anchors_" + output.name
del model.graph.value_info[:]
onnx.checker.check_model(model)
onnx.save(model, sys.argv[2])
print(f"exported {sys.argv[2]}")
