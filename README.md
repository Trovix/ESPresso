# ESPresso

A desktop app for designing FreeRTOS tasks and generating ESP-IDF C++ skeletons for ESP32, ESP32-S3, ESP32-C3 and ESP32-P4.

Lay out tasks, set their timing and connect data through queues, mailboxes or shared snapshots. Export the project, then write the hardware code in your usual editor.

![Pressure example: an ADC task sends readings to a CAN task through a mailbox.](docs/screenshots/canvas.png)

## Try it

[Download ESPresso](https://github.com/Trovix/ESPresso/releases/latest) for Windows, macOS or Linux. Open the app and choose **Pressure example** to explore a working layout.

1. Add tasks and connect their data.
2. Choose **Export skeleton** and review the generated C++.
3. Fill in the TODOs and build with **ESP-IDF 5.5+**. The Export screen provides commands.

For ESP32-P4, use a current ESP-IDF 5.5 patch release (5.5.3 or newer) or ESP-IDF 6.0+. Install the P4 toolchain and select the revision that matches the board in `idf.py menuconfig` before building. ESP32-P4 v1.x and v3.x require separate firmware builds. [Espressif's chip revision guide](https://documentation.espressif.com/esp32-p4-chip-revision-v3.x_user_guide_en.pdf#page=9)

![Export screen showing the generated ADC task implementation.](docs/screenshots/export.png)

_Screenshots show v1.2.2._

**Save layout** saves the diagram. To return after editing C++, use **Import edited code** on the exported folder and keep its `espresso.project.json`. Imported tasks support limited changes; each export creates a new folder.

New layouts default to `Documents/ESPresso/Projects` when saving. You can still choose another folder.

## Run from source

Requires Node.js 22.14+, CMake 3.20+ and a C++17 compiler. macOS/Linux also need libcurl 7.85+ development files.

```sh
git clone https://github.com/Trovix/ESPresso.git
cd ESPresso
npm ci
npm run build
npm start
```

Checks: `npm test`, `npm run test:e2e`, `npm run format:check`.

With ESP-IDF active and the S3 and P4 toolchains installed, `npm run test:idf` builds fresh pressure-node exports for both targets.

[Report a bug](https://github.com/Trovix/ESPresso/issues) · [MIT license](LICENSE)
