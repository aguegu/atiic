# atiic

JavaScript drivers for I2C and SPI sensors and displays, run from a PC
through WCH's CH341 USB adapter (`1a86:5512`, in its I2C/SPI mode) or its
high-speed successor the CH347 (I2C, SPI and its GPIOs: a CH347T in mode
1, or a CH347F): in Node.js, and in the browser over WebUSB; or Microchip's
MCP2221 / MCP2221A (I2C, in Node.js; WebHID in the browser). Write and test a device driver on
your desktop in a modern language, with unit tests, instead of reflashing a
microcontroller; or chart the readings in a web app, such as
[i2c.ninja](https://i2c.ninja).

> **See it live:** [i2c.ninja](https://i2c.ninja) runs these drivers in the
> browser. Nearly every sensor below has a page there with its wiring drawn,
> its readings charted live, and the physics behind it. Plug a sensor into a
> USB-to-I2C bridge and try it before writing a line of code.

- **Adapter-free drivers:** a driver takes any bus with `write`, `read`,
  `writeRead` (I2C), or `spi` and `pins` (SPI); the CH341, the CH347, the
  MCP2221 and dart are such buses.
- **I2C and SPI on one dongle:** the CH341's I2C at 20-750 kHz, its SPI
  (mode 0, ~110 KB/s), its D0-D5 lines as chip selects, resets, BUSY inputs.
- **The same driver on either bus:** `SpiRegisters` turns SPI and a chip
  select into the I2C drivers' register bus (the MPU-6500 and the BMX055
  run unchanged on both).
- **Tested on real hardware:** every device below has board tests, run on a
  bench of CH341T and CH341A dongles, besides host tests against fakes.

```js
import { Mpu6050 } from 'atiic';
import { openCh341 } from 'atiic/adapters/ch341/node';

const bus = await openCh341(400000); // I2C at 400 kHz
const imu = new Mpu6050(bus);
await imu.init();
console.log(await imu.measure()); // { accelerometers, gyroscopes, temperature }
```

## Devices

Each one board-tested (`npm run test:board`) on the bench; its datasheet's
sections and quirks are in the driver's source, the datasheets themselves
listed in [docs/datasheets.md](docs/datasheets.md).

### Sensors

| Device | Driver | Measures | Bus, address |
|---|---|---|---|
| InvenSense MPU-6050 | `Mpu6050` | 3-axis accelerometer, gyroscope, temperature; FIFO | I2C 0x68/0x69 |
| InvenSense MPU-6500 (GY-9250) | `Mpu6500` | 3-axis accelerometer, gyroscope; FIFO (8 kHz gyro over SPI) | I2C 0x68/0x69, SPI |
| Bosch BMX055 (CJMCU-900F) | `Bmx055Accel`, `Bmx055Gyro`, `Bmx055Mag` | 9 axes: accelerometer, gyroscope, magnetometer (compass) | I2C, SPI |
| Maxim / ADI MAX30102 | `Max30102` | pulse oximetry and heart rate (red and IR PPG), die temperature | I2C 0x57 |
| Sensirion SHT20 | `Sht20` | relative humidity, temperature | I2C 0x40 |
| TE (MEAS) HTU21D(F) | `Htu21d` | relative humidity, temperature (an SHT20's commands, faster) | I2C 0x40 |
| Sensirion SHT3x (SHT30, SHT31, SHT35) | `Sht3x` | relative humidity, temperature | I2C 0x44/0x45 |
| Sensirion SHT4x (SHT40, SHT41, SHT45) | `Sht4x` | relative humidity, temperature, a heater | I2C 0x44, 0x45 |
| TI HDC1080 | `Hdc1080` | relative humidity, temperature, a heater | I2C 0x40 |
| Sensylink CHT8305C | `Cht8305` | relative humidity, temperature, high-limit alerts, a heater | I2C 0x40, 0x44, 0x48, 0x4C |
| Analog Devices (Maxim) LM75 | `Lm75` | temperature, a thermal watchdog (OS) | I2C 0x48-0x4F |
| TI OPT3001 | `Opt3001` | ambient light, lux (0.01-83k, the eye's response) | I2C 0x44-0x47 |
| ams TCS34725 / TCS34727 | `Tcs34725` | colour: clear, red, green, blue (counts); gain, integration | I2C 0x29 |
| ams AS7341 | `As7341` | 11-channel spectrum: eight visible bands (415-680 nm), Clear, NIR; gain, integration | I2C 0x39 |
| Lite-On AP3216C | `Ap3216c` | ambient light (four ranges, a level more than exact lux), proximity by its IR LED, IR | I2C 0x1E |
| Goertek SPL06-001 | `Spl06` | barometric pressure (300-1100 hPa), temperature | I2C 0x77/0x76 |
| Bosch BMP280 | `Bmp280` | barometric pressure (300-1100 hPa), temperature; one measurement a call (forced) or measuring by itself, up to 166 a second (normal) | I2C 0x76/0x77 |
| ASAIR (Aosong) AGR12 / AGN12 / AGP12, I2C version (C) | `Agr12` | gauge pressure, kPa (0-40 to 0-1000 kPa, vacuum, +/-40/100 kPa); not looked for: name it | I2C 0x50, 30 kHz at most |
| ASAIR (Aosong) AGS2602 | `Ags2602` | TVOC, ppb (0-30000 ppb), the sensing film's resistance; 5 V supply, 2 s per reading, 120 s warm-up | I2C 0x1A, 100 kHz at most |
| Aosong AHT21B / AHT30 / AHT20 | `Aht21` | relative humidity, temperature (one protocol, not told apart) | I2C 0x38 |
| Maxim MAX30100 | `Max30100` | the MAX30102's elder: red and IR light through a fingertip (16-bit FIFO samples), the die temperature | I2C 0x57 |
| Sensirion SGP30 | `Sgp30` | air quality worked out on the chip: CO2eq (ppm), TVOC (ppb); its raw H2 and ethanol signals, baseline, humidity compensation, a self test | I2C 0x58 |
| Sensirion SGP40 | `Sgp40` | VOCs: its raw signal (the VOC Index is Sensirion's algorithm, on the host), humidity compensation, a self test | I2C 0x59 |
| ScioSense ENS160 | `Ens160` | air quality: the UBA's AQI (1-5), TVOC (ppb), eCO2 (ppm); temperature and humidity compensation | I2C 0x52/0x53 |
| ROHM BH1745NUC | `Bh1745` | colour: red, green, blue and clear light (counts) | I2C 0x38/0x39 |
| ST VL6180X | `Vl6180x` | proximity by time of flight (0-100 mm), ambient light (lux); ST's AN4545 settings | I2C 0x29 |
| ST VL53L1X | `Vl53l1x` | time-of-flight distance (to ~4 m) | I2C 0x29 |
| Melexis MLX90614 | `Mlx90614` | non-contact infrared temperature, ambient temperature | I2C 0x5A (SMBus, 100 kHz) |
| TI INA231 (INA226) | `Ina231` | current, bus voltage, power (shunt monitor) | I2C 0x40-0x4F |
| Analog Devices ADXL345 | `Adxl345` | 3-axis accelerometer (+/-16 g, full resolution), self test | I2C 0x53/0x1D |
| Honeywell HMC5883L | `Hmc5883l` | 3-axis magnetometer (compass), self test | I2C 0x1E |
| QST QMC5883L | `Qmc5883l` | 3-axis magnetometer (compass), a relative temperature | I2C 0x0D |
| InvenSense ITG-3200 | `Itg3200` | 3-axis gyroscope (+/-2000 deg/s), temperature | I2C 0x68/0x69 |

### Memory

| Device | Driver | Size | Bus, address |
|---|---|---|---|
| Atmel AT24C08 (the AT24C01A-16A family) | `At24c` | 1 KB EEPROM (the family: 128 B to 2 KB); reads, page writes | I2C 0x50-0x53 |

### I2C addresses

What each driver looks for, what picks the address, and where the bench
has had it. Addresses in **bold** are the ones board-tested.

| Device | Addresses | Picked by | On the bench |
|---|---|---|---|
| MPU-6050 | **0x68**, 0x69 | AD0 pin | 0x68 (GY-521) |
| MPU-6500 | **0x68**, 0x69 | AD0 pin | 0x68 (GY-9250); also SPI |
| BMX055 accelerometer | 0x18, **0x19** | SDO1 pin | 0x19 (CJMCU-900F); also SPI |
| BMX055 gyroscope | 0x68, **0x69** | SDO2 pin | 0x69 |
| BMX055 magnetometer | 0x10-0x12, **0x13** | SDO1 and CSB3 pins (Table 64) | 0x13 |
| ITG-3200 | **0x68**, 0x69 | AD0 pin | 0x68 |
| ADXL345 | **0x53**, 0x1D | SDO/ALT ADDRESS pin (low: 0x53) | 0x53 |
| HMC5883L | **0x1E** | fixed | 0x1E |
| QMC5883L | **0x0D** | fixed | 0x0D |
| OPT3001 | **0x44**, 0x45, 0x46, 0x47 | ADDR pin (GND, VDD, SDA, SCL) | 0x44 |
| AP3216C | **0x1E** | fixed | 0x1E (CJMCU-3216) |
| AS7341 | **0x39** | fixed | 0x39 |
| TCS34725 / TCS34727 | **0x29** | fixed | 0x29 (a TCS34727) |
| MAX30102 | **0x57** | fixed | 0x57 |
| SHT20 | **0x40** | fixed | 0x40 |
| SHT3x | **0x44**, 0x45 | ADDR pin (low: 0x44; never floating) | 0x44 |
| SPL06 | **0x77**, 0x76 | SDO pin (to GND: 0x76) | 0x77 |
| BMP280 | **0x76**, 0x77 | SDO pin (high: 0x77) | 0x76 (a 2-in-1 board with an MPU-6500, sold as MPU-9250 + BMP280) |
| AHT21B / AHT30 / AHT20 | **0x38** | fixed | 0x38 |
| MAX30100 | **0x57** | fixed | 0x57 |
| SGP30 | **0x58** | fixed | 0x58 |
| SGP40 | **0x59** | fixed | 0x59 |
| ENS160 | 0x52, 0x53 | MISO/ADDR pin at power-up (low: 0x52) | - |
| BH1745NUC | **0x38**, 0x39 | ADDR pin (low: 0x38) | 0x38 |
| VL6180X | **0x29** | 0x29 at power-up; software can move it (not in atiic) | 0x29 |
| VL53L1X | **0x29** | 0x29 at power-up; software can move it (ST's driver; not in atiic) | 0x29 |
| MLX90614 | **0x5A** | its EEPROM (SMBus address, 0x0E); not changed by atiic | 0x5A |
| INA231 | **0x40**-0x4F | A0, A1 pins | 0x40 |
| AT24C08 | **0x50-0x53** (one per 256-byte block) | A2 pin (high: 0x54-0x57) | 0x50-0x53 |
| AGR12 / AGN12 / AGP12 | **0x50** | fixed | 0x50 |

Shared addresses to keep apart on one bus: 0x68/0x69 (the MPUs, the
ITG-3200, the BMX055's gyro), 0x40 (the SHT20, an INA231 with A0 and A1
low), 0x53 (the ADXL345, an ENS160 with ADDR high and an AT24C08's last block: on r8845 both
answered, reads looked right, and the ADXL's writes landed in the EEPROM),
0x50 (an AT24C and an AGR12: the AGR12's measurement command is a write
of 0x12 at 0xAC to an AT24C01-16, and read alone each answers 0xFF, so
`Agr12` is never looked for: a page or a bench names it).

### Displays

| Device | Driver | Panel | Bus |
|---|---|---|---|
| Sitronix ST7735S | `St7735s` | 0.96" 80x160 IPS TFT, 12/16/18-bit colour, hardware scrolling | SPI |
| GalaxyCore GC9107 | `Gc9107` | 1.45" 60x160 IPS TFT | SPI |
| GalaxyCore GC9A01 | `Gc9a01` | 1.28" round 240x240 IPS TFT | SPI |
| Solomon Systech SSD1680 | `Ssd1680` | 1.54" 152x152 e-paper (e-ink): full and partial refresh, deep sleep | SPI, BUSY |
| Solomon Systech SSD1681 | `Ssd1681` | 1.54" 200x200 e-paper (e-ink) | SPI, BUSY |
| Sitronix ST7302 | `St7302` | 2.13" 122x250 reflective mono TFT (low power) | SPI |

Tried and not supported yet: Aosong's AGS10 (TVOC) wants I2C at 15 kHz or
under, below the CH341's slowest (20 kHz); dart goes to 10 kHz
([docs/dart.md](docs/dart.md)), but the one AGS10 module tried holds SCL
low from power-up.

## Docs

- The bench, wiring, each device: [docs/setup.md](docs/setup.md)
- The CH341 adapter (I2C, SPI, D0-D7, speeds): [docs/ch341.md](docs/ch341.md)
- The CH347 adapter (its modes, I2C as measured): [docs/ch347.md](docs/ch347.md)
- The dart adapter (the user's own bridge, WebUSB or Web Bluetooth, clock stretching waited for): [docs/dart.md](docs/dart.md)
- The MCP2221 adapter (Microchip's MCP2221/MCP2221A: I2C over its HID interface, Linux's hid-mcp2221 detached in Node): [docs/mcp2221.md](docs/mcp2221.md)
- The CH341 and CH347 side by side on I2C: [docs/i2c_adapters.md](docs/i2c_adapters.md)
- Releases: [releases.md](releases.md)

1.0.0 started over from an empty tree. The STC8H Atiic serial-to-I2C bridge
and its drivers end at [0.5.1](https://github.com/aguegu/atiic/tree/0.5.1).

## License

MIT ([LICENSE](LICENSE)), from 1.0.1. Up to 0.5.1 it was MPL-2.0.

Third party, their notices kept in the files:

- `src/devices/bmx055-mag.js` follows Bosch Sensortec's [BMM150 Sensor
  API](https://github.com/boschsensortec/BMM150_SensorAPI) for the
  magnetometer's compensation (BSD-3-Clause).
- `src/devices/vl53l1x.js` carries ST's Ultra Lite Driver default
  configuration and sequence (BSD-3-Clause).
