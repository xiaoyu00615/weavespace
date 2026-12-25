# SEC-ASYNC-01 evidence

Base 9c4edad47e5dea80abac700af59c7e909884d3d8. PR #73.
- RED bfe22e9d8d678d6274c0ba001f13312ed2a2ebba: run 51809259797 job 160170197124, R01 expected 403 actual 200.
- GREEN 09efd771587610a6018ad59904f397d38920a119: five post-await guards corrected; run 51809770211 job 160171810297 T72-S02 stale static assertion failed, artifact 17857841876.
- R1 43969fc8329380e795393cfb5366ac1495bd6f85: five workflows passed; terminal run 51810167439 job 160173083134 R01 and T72-S02 pass, artifact 17858216463.
- R2: direct extension matrix five actions x four authorization/abort states, stream event guard three invalidation modes. StreamHandled 200 is internal completion marker, not a new payload. Tests do not establish rollback of committed effects, real transport revocation or native cleanup. Existing lifecycle tests remain unchanged. Full CI pending.
