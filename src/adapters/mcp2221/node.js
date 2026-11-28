// The MCP2221 in Node: the usb package's WebUSB gives a USBDevice, and on
// it Mcp2221 claims the HID interface itself (a browser's WebUSB refuses
// HID; there it's WebHID). On Linux the kernel's hid-mcp2221 holds that
// interface (an i2c-N bus of its own): it's detached first, and attached
// again at close (r8845: i2c-22 gone during a run, back after). The user
// needs write access to the device node (a udev rule, docs/mcp2221.md).
import { WebUSB } from 'usb';
import Mcp2221, { FILTERS, findInterface } from './index.js';

// speed: I2C's SCL, Hz
export async function openMcp2221(speed = 100000) {
  const webusb = new WebUSB({ allowAllDevices: true });
  const device = await webusb.requestDevice({ filters: FILTERS });
  await device.open();
  if (device.configuration === null) await device.selectConfiguration(1);
  const { number } = findInterface(device.configuration);
  let detached = false;
  if (process.platform === 'linux') {
    try {
      await device.detachKernelDriver(number);
      detached = true;
    } catch {
      // none bound: nothing to detach
    }
  }
  const bus = await new Mcp2221(device).open(speed);
  if (detached) {
    // the kernel's driver back once released: Linux's own i2c-N again
    bus.link.close = async () => {
      await device.releaseInterface(number);
      try {
        await device.attachKernelDriver(number);
      } catch {
        // not given back (unplugged, or no driver): the next plug-in binds it
      }
      await device.close();
    };
  }
  return bus;
}

export default openMcp2221;
