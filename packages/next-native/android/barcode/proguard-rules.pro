# BarcodeDetector's decoder (src/cli/android/barcode.ts): the runtime finds it by name (js/NNBarcode.kt); R8 keeps of
# ZXing's core what NNBarcodeZXing reaches.
-keep class dev.nextnative.barcode.NNBarcodeDetector { public <init>(); }
