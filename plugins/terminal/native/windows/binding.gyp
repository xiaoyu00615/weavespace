{
  "targets": [
    {
      "target_name": "terminal_launcher",
      "sources": ["terminal_launcher.cc"],
      "defines": ["NAPI_VERSION=8"],
      "msvs_settings": {
        "VCCLCompilerTool": {
          "AdditionalOptions": ["/std:c++17", "/EHsc"]
        }
      }
    }
  ]
}
