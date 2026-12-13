{
  "targets": [
    {
      "target_name": "diagnostic_history_native",
      "sources": [
        "diagnostic_history_native.cc"
      ],
      "libraries": [
        "advapi32.lib"
      ],
      "defines": [
        "NAPI_VERSION=8"
      ],
      "msvs_settings": {
        "VCCLCompilerTool": {
          "AdditionalOptions": [
            "/std:c++17",
            "/EHsc"
          ]
        }
      }
    }
  ]
}
