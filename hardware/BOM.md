# CrashBeacon Optional Hardware Node — Bill of Materials (BOM)

CrashBeacon's primary deployment is **zero-hardware (smartphone only)**. This optional **CrashBeacon Black-Box Node** is designed for fleets, buses, and rural taxis to overcome the #1 physical limitation of smartphones: **a destroyed handset or detached vehicle power**.

All prices are indicative Indian retail prices (Robu.in / ElectronicsComp / local markets, Dec 2026) — indicative estimates, verify before procurement.

| # | Part | Role | Interface / Pin | Est. Cost (INR) |
|---|---|---|---|---:|
| 1 | **ESP32-WROOM-32 DevKit v1** | Main MCU (50 Hz fusion FSM, BLE link to phone) | — | ₹380 |
| 2 | **MPU-6050 6-axis IMU** | ±16 g accel + ±2000 °/s gyro crash/rollover sensing | I²C (`SDA=GPIO21`, `SCL=GPIO22`) | ₹120 |
| 3 | **u-blox NEO-6M GPS + Patch Antenna** | Standalone crash lat/lon, speed & heading | UART2 (`RX=GPIO16`, `TX=GPIO17`, 9600) | ₹350 |
| 4 | **A7670C / SIM7670C 4G LTE Cat-1** *(or SIM800L 2G bench)* | Independent GSM-7 SMS dispatch (≤160 chars) | UART1 (`RX=GPIO26`, `TX=GPIO27`, 115200) | ₹1,150 *(₹290 2G)* |
| 5 | **MQ-2 Smoke/Gas Sensor** *(optional)* | Cabin smoke cue for unconscious fire flag | ADC (`AO=GPIO34` via 2:1 divider) | ₹110 |
| 6 | **10 kΩ NTC Thermistor / DS18B20** *(optional)* | Rapid cabin temperature-rise check | 1-Wire (`GPIO4`) / ADC | ₹45 |
| 7 | **18650 Li-Ion Cell (2600 mAh) + Holder** | Backup power after vehicle battery cutoff | via TP4056 + Buck | ₹210 |
| 8 | **TP4056 USB-C + LM2596 12V→5V Buck** | Car 12V charging + surge-protected regulation | VIN `12V` → `5V`/`4.0V` rail | ₹140 |
| 9 | **3× Tactile Buttons (12 mm illuminated)** | Physical `CANCEL`, `FIRE`, `TRAPPED` overrides | `GPIO13`, `GPIO14`, `GPIO25` (INPUT_PULLUP) | ₹60 |
| 10 | **Active 5V Piezo Buzzer + Status LEDs** | 10 s audible countdown & arming state | `GPIO32` (buzzer), `GPIO33` (LED) | ₹40 |
| 11 | **ABS/PETG Enclosure (3D printed)** | Dash/console IP54 shock-mounted box | See `enclosure/crashbeacon_box.scad` | ₹140 |
| 12 | **Perfboard, JST wires, fuse holder (2A)** | Harness & 12V safety protection | Inline 2A blade fuse | ₹95 |

- **Indicative 4G LTE Cat-1 Field Node Total:** **~₹2,840** *(~₹1,980 for SIM800L 2G lab bench prototype; note India 2G networks are phasing down — use 4G LTE Cat-1 for field pilots).*
- **Safety note:** Do **not** draw ignition power without an inline 2A fuse and TVS diode on vehicle 12V lines (automotive load-dump spikes can exceed 40 V). Mount the enclosure rigidly to the chassis/dashboard tunnel using VHB tape or bracket; never mount near airbag deployment zones.
