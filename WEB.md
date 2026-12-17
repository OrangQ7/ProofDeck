# Optional web trial

Use Node.js 24 and run `npm ci` followed by `npm run web`. Visit [the local trial](http://127.0.0.1:5198/?lang=en). For a prebuilt trial use `npm run web:build` then `npm run web:serve`. The server and UI are both required for imports.

The trial has no AI credentials or connected inbox. Each file may be up to 80 MiB. Files are processed on the computer running the server. Use fictional or redacted materials only. Browser tabs in the same profile share a session. Idle sessions expire after an hour. A process crash can leave temporary files on disk.

Keep the trial on loopback for local evaluation. The Dockerfile is an example for testing a single instance. Do not open file uploads to the public without reviewing isolation, resource limits, retention, access controls and privacy requirements. For a portable demonstration use either HTML file in the repository root.
