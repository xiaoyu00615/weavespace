{
  "targets": [
    {
      "target_name": "terminal_async_probe",
      "sources": ["terminal_async_probe.cc"],
      "defines": ["NAPI_VERSION=8"],
      "msvs_settings": {
        "VCCLCompilerTool": {
          "AdditionalOptions": ["/std:c++17", "/EHsc"]
        }
      }
    }
  ]
}
