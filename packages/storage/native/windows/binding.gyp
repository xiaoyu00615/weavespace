{
  "targets": [
    {
      "target_name": "ai_session_native",
      "sources": [
        "ai_session_native.cc",
        "ai_image_decode.cc"
      ],
      "libraries": ["windowscodecs.lib", "ole32.lib"],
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
