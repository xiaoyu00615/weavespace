{
  "targets": [
    {
      "target_name": "ai_credential_vault",
      "sources": [
        "credential_vault.cc"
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
