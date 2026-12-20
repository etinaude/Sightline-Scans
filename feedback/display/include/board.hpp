// The display board: ESP32-2424S012, an ESP32-C3 with a 1.28" 240x240 GC9A01 round screen
// (pins as in rzeldent/platformio-espressif32-sunton). For another board, change this file.
#pragma once
#include <LovyanGFX.hpp>

// The rig's status arrives on UART0, the ESP32's main serial port (the one its USB port speaks
// on a board with a USB-serial chip). Wire the SBC's TX to LINK_RX_PIN, and GND to GND.
constexpr uint32_t LINK_BAUD = 115200;
constexpr int8_t LINK_RX_PIN = 20;  // U0RXD on the C3
constexpr int8_t LINK_TX_PIN = 21;  // U0TXD: not needed, nothing is sent back

// GC9A01 IPS panels want inverted colours: flip this if black looks white.
constexpr bool PANEL_INVERT = true;
constexpr uint8_t PANEL_ROTATION = 0;  // 0-3: quarter turns; 4-7: the same, mirrored
constexpr uint8_t BRIGHTNESS = 180;    // 0-255: bright enough in daylight, not blinding in a cave

class LGFX : public lgfx::LGFX_Device {
  lgfx::Panel_GC9A01 panel_;
  lgfx::Bus_SPI bus_;
  lgfx::Light_PWM light_;

 public:
  LGFX() {
    auto bus = bus_.config();
    bus.spi_host = SPI2_HOST;
    bus.spi_mode = 0;
    bus.freq_write = 80000000;
    bus.freq_read = 20000000;
    bus.spi_3wire = true;
    bus.use_lock = true;
    bus.dma_channel = SPI_DMA_CH_AUTO;
    bus.pin_sclk = 6;
    bus.pin_mosi = 7;
    bus.pin_miso = -1;
    bus.pin_dc = 2;
    bus_.config(bus);
    panel_.setBus(&bus_);

    auto panel = panel_.config();
    panel.pin_cs = 10;
    panel.pin_rst = -1;
    panel.pin_busy = -1;
    panel.panel_width = 240;
    panel.panel_height = 240;
    panel.readable = false;
    panel.invert = PANEL_INVERT;
    panel.rgb_order = false;
    panel.bus_shared = false;
    panel_.config(panel);

    auto light = light_.config();
    light.pin_bl = 3;
    light.invert = false;
    light.freq = 44100;
    light.pwm_channel = 0;
    light_.config(light);
    panel_.setLight(&light_);

    setPanel(&panel_);
  }
};
