/*
 * CrashBeacon Black-Box Node — ESP32 Companion Firmware (v1.0)
 * Hardware: ESP32-WROOM-32 + MPU-6050 (±16g / ±2000 dps) + NEO-6M GPS
 *           + SIM7670C / A7670C 4G LTE (or SIM800L 2G) + optional MQ-2 smoke sensor
 *
 * Purpose: Survives smartphone damage and vehicle 12V battery cutoff.
 * Emits the EXACT same <=160-char GSM-7 SMS format as src/engine/sosDispatcher.js.
 *
 * Libraries (Arduino Library Manager):
 *   - Wire (built-in)
 *   - TinyGPSPlus by Mikal Hart
 *
 * IMPORTANT: Replace DEMO_EMERGENCY_NUMBER before bench/field SMS testing.
 * Live routing to ERSS-112 requires official state police / C-DAC approval.
 * Note: Compile/flash on Arduino IDE / PlatformIO; not hardware-bench tested here.
 */

#include <Wire.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <math.h>

// -------- Pin Map --------
#define PIN_I2C_SDA       21
#define PIN_I2C_SCL       22
#define PIN_GPS_RX        16  // ESP32 RX <- NEO-6M TX
#define PIN_GPS_TX        17  // ESP32 TX -> NEO-6M RX
#define PIN_MODEM_RX      26  // ESP32 RX <- Modem TX
#define PIN_MODEM_TX      27  // ESP32 TX -> Modem RX
#define PIN_BTN_CANCEL    13  // Active LOW: "I AM OK"
#define PIN_BTN_FIRE      14  // Active LOW: One-tap FIRE flag
#define PIN_BTN_TRAPPED   25  // Active LOW: One-tap TRAPPED flag
#define PIN_BUZZER        32
#define PIN_LED_STATUS    33
#define PIN_MQ2_ADC       34  // Optional smoke sensor (2:1 voltage divider -> 0..3.3V)

// -------- Tunable Constants (matches src/engine/crashDetector.js Car profile) --------
static const char* EMERGENCY_NUMBER = "+919000000001"; // FILL: pilot contact number
static const uint8_t MPU_ADDR       = 0x68;
static const float   G0             = 9.80665f;
static const float   SAMPLE_HZ      = 50.0f;
static const uint32_t SAMPLE_MS     = 20;
static const float   CAND_THR_G     = 3.1f;
static const float   IMPACT_THR_G   = 4.2f;
static const float   ROLL_TILT_DEG  = 58.0f;
static const float   ROLL_GYRO_DPS  = 190.0f;
static const uint32_t VERIFY_MS     = 2500;
static const uint32_t COUNTDOWN_MS  = 10000;
static const uint32_t SMOKE_DELTA   = 650;  // ADC counts above baseline (~0.5V rise)

enum NodeState { NORMAL, VERIFYING, COUNTDOWN, DISPATCHED };

HardwareSerial SerialGPS(2);
HardwareSerial SerialModem(1);
TinyGPSPlus gps;

NodeState state = NORMAL;
uint32_t lastSampleMs = 0;
uint32_t candStartMs = 0;
uint32_t countdownStartMs = 0;

float gxLP = 0, gyLP = 0, gzLP = G0;
float baseGx = 0, baseGy = 0, baseGz = G0;
float peakLinG = 0, maxTiltDeg = 0;
float intRollDeg = 0, intPitchDeg = 0;
float preSpeedKmh = 0, minSpeedKmh = 0;
int   highGSamples = 0;
int   smokeBaseline = 0;
bool  flagFire = false;
bool  flagTrapped = false;
bool  flagRollover = false;

void mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(val);
  Wire.endTransmission(true);
}

void mpuInit() {
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  mpuWrite(0x6B, 0x00); // Wake up MPU-6050
  mpuWrite(0x1A, 0x03); // DLPF ~44 Hz bandwidth
  mpuWrite(0x1C, 0x18); // Accel ±16 g (2048 LSB/g)
  mpuWrite(0x1B, 0x18); // Gyro ±2000 deg/s (16.4 LSB/(deg/s))
}

bool mpuRead(float& ax, float& ay, float& az, float& gx, float& gy, float& gz) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)MPU_ADDR, 14, true) != 14) return false;

  int16_t rawAx = (Wire.read() << 8) | Wire.read();
  int16_t rawAy = (Wire.read() << 8) | Wire.read();
  int16_t rawAz = (Wire.read() << 8) | Wire.read();
  Wire.read(); Wire.read(); // temperature skipped
  int16_t rawGx = (Wire.read() << 8) | Wire.read();
  int16_t rawGy = (Wire.read() << 8) | Wire.read();
  int16_t rawGz = (Wire.read() << 8) | Wire.read();

  ax = (rawAx / 2048.0f) * G0;
  ay = (rawAy / 2048.0f) * G0;
  az = (rawAz / 2048.0f) * G0;
  gx = rawGx / 16.4f;
  gy = rawGy / 16.4f;
  gz = rawGz / 16.4f;
  return true;
}

float angleBetweenDeg(float ax, float ay, float az, float bx, float by, float bz) {
  float na = sqrtf(ax*ax + ay*ay + az*az);
  float nb = sqrtf(bx*bx + by*by + bz*bz);
  if (na < 1e-4f || nb < 1e-4f) return 0.0f;
  float c = (ax*bx + ay*by + az*bz) / (na * nb);
  if (c > 1.0f) c = 1.0f;
  if (c < -1.0f) c = -1.0f;
  return acosf(c) * 57.29578f;
}

void sendGsm7Sms(const char* number, const String& body) {
  SerialModem.println("AT+CMGF=1");      // Text mode
  delay(200);
  SerialModem.println("AT+CSCS=\"GSM\"");
  delay(150);
  SerialModem.print("AT+CMGS=\"");
  SerialModem.print(number);
  SerialModem.println("\"");
  delay(300);
  SerialModem.print(body.substring(0, 160));
  SerialModem.write(26);                 // Ctrl+Z sends SMS
  delay(1200);
}

String buildSmsPayload() {
  String tags = "";
  if (flagFire) tags += "FIRE,";
  if (flagTrapped) tags += "TRAPPED,";
  if (tags.length() == 0) tags = "UNCONFIRMED";
  else tags.remove(tags.length() - 1);

  float lat = gps.location.isValid() ? gps.location.lat() : 0.0f;
  float lon = gps.location.isValid() ? gps.location.lng() : 0.0f;

  char buf[161];
  snprintf(
    buf, sizeof(buf),
    "CRASHBEACON SOS [%s] %.5f,%.5f %.1fg%s %.0fkmh maps.google.com/?q=%.5f,%.5f",
    tags.c_str(), lat, lon, peakLinG,
    flagRollover ? " ROLL" : "", preSpeedKmh, lat, lon
  );
  return String(buf);
}

void setup() {
  Serial.begin(115200);
  SerialGPS.begin(9600, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);
  SerialModem.begin(115200, SERIAL_8N1, PIN_MODEM_RX, PIN_MODEM_TX);

  pinMode(PIN_BTN_CANCEL, INPUT_PULLUP);
  pinMode(PIN_BTN_FIRE, INPUT_PULLUP);
  pinMode(PIN_BTN_TRAPPED, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED_STATUS, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
  digitalWrite(PIN_LED_STATUS, HIGH);

  mpuInit();
  delay(300);
  smokeBaseline = analogRead(PIN_MQ2_ADC);
  Serial.println("CrashBeacon Node ready (50 Hz IMU + GPS + SMS fallback).");
}

void loop() {
  while (SerialGPS.available()) gps.encode(SerialGPS.read());

  // Manual hazard buttons active in COUNTDOWN or DISPATCHED
  if (state == COUNTDOWN && digitalRead(PIN_BTN_CANCEL) == LOW) {
    state = NORMAL;
    digitalWrite(PIN_BUZZER, LOW);
    flagFire = false; flagTrapped = false;
    Serial.println("CANCEL pressed — SOS aborted.");
    delay(400);
  }
  if ((state == COUNTDOWN || state == DISPATCHED) && digitalRead(PIN_BTN_FIRE) == LOW) {
    flagFire = true;
    Serial.println("FIRE flag armed.");
    if (state == DISPATCHED) sendGsm7Sms(EMERGENCY_NUMBER, buildSmsPayload());
    delay(350);
  }
  if ((state == COUNTDOWN || state == DISPATCHED) && digitalRead(PIN_BTN_TRAPPED) == LOW) {
    flagTrapped = true;
    Serial.println("TRAPPED flag armed.");
    if (state == DISPATCHED) sendGsm7Sms(EMERGENCY_NUMBER, buildSmsPayload());
    delay(350);
  }

  uint32_t now = millis();
  if (now - lastSampleMs < SAMPLE_MS) return;
  float dt = (now - lastSampleMs) / 1000.0f;
  lastSampleMs = now;

  float ax, ay, az, gx, gy, gz;
  if (!mpuRead(ax, ay, az, gx, gy, gz)) return;

  float speedKmh = gps.speed.isValid() ? gps.speed.kmph() : 0.0f;
  float rawLinX = ax - gxLP, rawLinY = ay - gyLP, rawLinZ = az - gzLP;
  float linG = sqrtf(rawLinX*rawLinX + rawLinY*rawLinY + rawLinZ*rawLinZ) / G0;
  float gyroMag = sqrtf(gx*gx + gy*gy + gz*gz);

  // Freeze slow gravity LPF during high-G pulse so crash peak is preserved
  if (linG < 2.2f) {
    gxLP = 0.96f * gxLP + 0.04f * ax;
    gyLP = 0.96f * gyLP + 0.04f * ay;
    gzLP = 0.96f * gzLP + 0.04f * az;
  }

  if (state == NORMAL) {
    if (linG >= CAND_THR_G || gyroMag >= ROLL_GYRO_DPS) {
      state = VERIFYING;
      candStartMs = now;
      baseGx = gxLP; baseGy = gyLP; baseGz = gzLP;
      peakLinG = linG; maxTiltDeg = 0;
      intRollDeg = 0; intPitchDeg = 0;
      preSpeedKmh = speedKmh; minSpeedKmh = speedKmh;
      highGSamples = (linG >= 2.2f) ? 1 : 0;
      flagFire = false; flagTrapped = false; flagRollover = false;
      Serial.printf("CANDIDATE: %.2fg / %.0fdps\n", linG, gyroMag);
    }
  } else if (state == VERIFYING) {
    if (linG > peakLinG) peakLinG = linG;
    if (speedKmh < minSpeedKmh) minSpeedKmh = speedKmh;
    if (linG >= 2.2f) highGSamples++;
    intRollDeg += gy * dt;
    intPitchDeg += gx * dt;
    float gravTilt = angleBetweenDeg(baseGx, baseGy, baseGz, gxLP, gyLP, gzLP);
    float gyroTilt = sqrtf(intRollDeg*intRollDeg + intPitchDeg*intPitchDeg);
    if (gravTilt > maxTiltDeg) maxTiltDeg = gravTilt;
    if (gyroTilt > maxTiltDeg) maxTiltDeg = gyroTilt;

    // Optional cabin smoke early indicator
    if (analogRead(PIN_MQ2_ADC) - smokeBaseline > (int)SMOKE_DELTA) {
      flagFire = true;
    }

    if (now - candStartMs >= VERIFY_MS) {
      float dropRatio = (preSpeedKmh >= 20.0f) ? (preSpeedKmh - minSpeedKmh) / preSpeedKmh : 0.0f;
      flagRollover = (maxTiltDeg >= ROLL_TILT_DEG);
      bool impactOk = (peakLinG >= IMPACT_THR_G && highGSamples >= 2 && (dropRatio >= 0.45f || flagRollover || peakLinG >= 7.5f));
      bool rollOk = (flagRollover && (peakLinG >= 1.5f || dropRatio >= 0.35f));

      if (impactOk || rollOk) {
        state = COUNTDOWN;
        countdownStartMs = now;
        Serial.println("CRASH CONFIRMED — 10s cancel countdown started.");
      } else {
        state = NORMAL;
        Serial.printf("REJECTED (peak=%.2fg tilt=%.0fdeg drop=%.0f%%)\n", peakLinG, maxTiltDeg, dropRatio*100);
      }
    }
  } else if (state == COUNTDOWN) {
    // Pulse buzzer every 500 ms
    digitalWrite(PIN_BUZZER, ((now / 250) % 2 == 0) ? HIGH : LOW);
    if (analogRead(PIN_MQ2_ADC) - smokeBaseline > (int)SMOKE_DELTA) flagFire = true;

    if (now - countdownStartMs >= COUNTDOWN_MS) {
      digitalWrite(PIN_BUZZER, LOW);
      state = DISPATCHED;
      String sms = buildSmsPayload();
      Serial.println("DISPATCHING SMS: " + sms);
      sendGsm7Sms(EMERGENCY_NUMBER, sms);
    }
  }
}
