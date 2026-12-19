/***********************************************************************
 * YoLink leak sensor device support
 *
 * Copyright (c) 2022-2026 David Kerr
 *
 */

import { PlatformAccessory, CharacteristicValue } from 'homebridge';
import { YoLinkHomebridgePlatform, YoLinkDevice } from './platform';
import { YoLinkPlatformAccessory } from './platformAccessory';

/***********************************************************************
 * MultiCapsLeakSensor support (e.g. YS7984 Water Leak Sensor 6)
 *
 * This device type reports water detection, temperature and humidity
 * nested one level deeper than the LeakSensor type. The same shape is
 * returned by fetchState and in MQTT messages, e.g.
 *  {
 *    "alarm": [],
 *    "battery": 4,
 *    "state": { "waterDetection": "normal", "temperature": 19.4, "humidity": 48.7 },
 *    "waterDetectionMode": "WaterLeak",
 *    "stateChangedAt": 1765843560000
 *  }
 * waterDetection is "normal" or "leak". In "WaterPeak" mode the meaning is
 * reversed, "normal" means water detected (as in YoSmart's yolink-api and Home Assistant).
 *
 * The LeakSensor type reports state "normal" or "alert" in water leak mode. In
 * water exhaustion mode (e.g. YS7904-UC) it reports "full" or "dry" instead, and
 * the YoLink app alerts on "dry", so report that as a leak to HomeKit.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isLeak(state: any): boolean {
  if (state?.state && typeof state.state === 'object') {
    return (state.waterDetectionMode === 'WaterPeak')
      ? (state.state.waterDetection === 'normal')
      : (state.state.waterDetection === 'leak');
  }
  return (state?.state === 'alert') || (state?.state === 'dry');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isContactDetected(state: any): boolean {
  return (state?.state && typeof state.state === 'object')
    ? isLeak(state)
    : (state?.state === 'closed');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sensorValue(state: any, key: string): number | undefined {
  const v = (state?.state && typeof state.state === 'object') ? state.state[key] : undefined;
  return (typeof v === 'number') ? v : undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function temperatureOf(state: any): number | undefined {
  return sensorValue(state, 'temperature') ?? state?.devTemperature;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function humidityOf(state: any): number | undefined {
  return sensorValue(state, 'humidity') ?? state?.devHumidity;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function leakText(state: any): string {
  return (state?.state && typeof state.state === 'object') ? state.state.waterDetection : state?.state;
}

// MultiCapsLeakSensor reports a disconnected or failed probe as "Alert.DetectorError"
// in its alarm list. Other leak sensors have no alarm list, so this returns false for them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function hasDetectorError(state: any): boolean {
  return Array.isArray(state?.alarm) && state.alarm.includes('Alert.DetectorError');
}

/***********************************************************************
 * initLeakSensor
 * Initialize the leak sensor device services
 */
export async function initLeakSensor(this: YoLinkPlatformAccessory): Promise<void> {
  const platform: YoLinkHomebridgePlatform = this.platform;
  const accessory: PlatformAccessory = this.accessory;
  const device: YoLinkDevice = accessory.context.device;

  if (device.config.leakAsContact) {
    // User requests that we report to HomeKit as a contact sensor
    platform.log.info(`[${device.deviceMsgName}] Creating HomeKit contact sensor instead of leak sensor`);
    // Remove the leak sensor accessory if we previously used that
    accessory.removeService(accessory.getService(platform.Service.LeakSensor)!);
    // And now add it as a contact sensor.
    this.leakService = accessory.getService(platform.Service.ContactSensor)
      || accessory.addService(platform.Service.ContactSensor);
    this.leakService.setCharacteristic(platform.Characteristic.Name, device.name);
  } else {
    // Remove the contact sensor accessory if we previously used that
    accessory.removeService(accessory.getService(platform.Service.ContactSensor)!);
    // And now add it as a leak sensor.
    this.leakService = accessory.getService(platform.Service.LeakSensor)
      || accessory.addService(platform.Service.LeakSensor);
    this.leakService.setCharacteristic(platform.Characteristic.Name, device.name);
  }

  if (device.config.temperature) {
    // If requested add a service for the internal device temperature.
    this.thermoService = accessory.getService(platform.Service.TemperatureSensor)
      || accessory.addService(platform.Service.TemperatureSensor);
    this.thermoService.setCharacteristic(platform.Characteristic.Name, device.name + ' Temperature');
  } else {
    // If not requested then remove it if it already exists.
    accessory.removeService(accessory.getService(platform.Service.TemperatureSensor)!);
    this.thermoService = undefined;
  }

  if (device.config.humidity) {
    // If requested add a service for the internal device humidity.
    this.hydroService = accessory.getService(platform.Service.HumiditySensor)
      || accessory.addService(platform.Service.HumiditySensor);
    this.hydroService.setCharacteristic(platform.Characteristic.Name, device.name + ' Humidity');
  } else {
    // Remove the humidity sensor accessory in case we previously created it.
    accessory.removeService(accessory.getService(platform.Service.HumiditySensor)!);
    this.hydroService = undefined;
  }

  // Call get handler to initialize data fields to current state and set
  // timer to regularly update the data.
  await this.refreshDataTimer(handleGetBlocking.bind(this));

  // Once we have initial data, setup all the Homebridge handlers
  if (device.config.leakAsContact) {
    this.leakService.getCharacteristic(platform.Characteristic.ContactSensorState)
      .onGet(handleGet.bind(this, 'contact'));
  } else {
    this.leakService.getCharacteristic(platform.Characteristic.LeakDetected)
      .onGet(handleGet.bind(this));
  }
  this.thermoService?.getCharacteristic(platform.Characteristic.CurrentTemperature)
    .onGet(handleGet.bind(this, 'thermo'));
  this.hydroService?.getCharacteristic(platform.Characteristic.CurrentRelativeHumidity)
    .onGet(handleGet.bind(this, 'hydro'));
}

/***********************************************************************
 * handleGet
 *
 * This is an example of JSON object returned.
 *  {
 *    "online": true,
 *    "state": {
 *      "battery": 4,
 *      "devTemperature": 25,
 *      "interval": 20,
 *      "state": "normal",
 *      "version": "030d",
 *      "sensorMode": "WaterLeak",
 *      "supportChangeMode": false,
 *      "stateChangedAt": 1656502562174
 *    },
 *    "deviceId": "abcdef1234567890",
 *    "reportAt": "2022-07-22T15:37:08.126Z"
 *  }
 */
async function handleGet(this: YoLinkPlatformAccessory, devSensor = 'main'): Promise<CharacteristicValue> {
  // wrapping the semaphone blocking function so that we return to Homebridge immediately
  // even if semaphore not available.
  const platform: YoLinkHomebridgePlatform = this.platform;
  const device: YoLinkDevice = this.accessory.context.device;
  handleGetBlocking.bind(this, devSensor)()
    .then((v) => {
      switch (devSensor) {
        case 'thermo':
          this.thermoService.updateCharacteristic(platform.Characteristic.CurrentTemperature, v);
          break;
        case 'hydro':
          this.hydroService.updateCharacteristic(platform.Characteristic.CurrentRelativeHumidity, v);
          break;
        case 'contact':
          this.leakService.updateCharacteristic(platform.Characteristic.ContactSensorState, v);
          break;
        default:
          this.leakService.updateCharacteristic(platform.Characteristic.LeakDetected, v);
          break;
      }
    });
  // Return current state of the device pending completion of the blocking function
  switch (devSensor) {
    case 'thermo':
      return (temperatureOf(device.data?.state) ?? -270);
    case 'hydro':
      return (humidityOf(device.data?.state) ?? 0);
    case 'contact':
      return (isContactDetected(device.data?.state)
        ? platform.api.hap.Characteristic.ContactSensorState.CONTACT_DETECTED
        : platform.api.hap.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED);
    default:
      return isLeak(device.data?.state);
  }
}

async function handleGetBlocking(this: YoLinkPlatformAccessory, devSensor = 'main'): Promise<CharacteristicValue> {
  const platform: YoLinkHomebridgePlatform = this.platform;
  const device: YoLinkDevice = this.accessory.context.device;
  // serialize access to device data.
  const releaseSemaphore = await device.semaphore.acquire();
  // 'thermo' uses -270 as the minimum accepted value for default
  let rc = (devSensor === 'main') ? platform.api.hap.Characteristic.LeakDetected.LEAK_NOT_DETECTED
    : (devSensor === 'hydro') ? 0 : -270;
  try {
    if (await this.checkDeviceState(platform, device) && device.data.online) {
      // A disconnected probe can't sense water, so report it as a fault.
      const detectorError = hasDetectorError(device.data.state);
      this.leakService
        .updateCharacteristic(platform.Characteristic.StatusActive, true)
        .updateCharacteristic(platform.Characteristic.StatusFault, detectorError);
      switch (devSensor) {
        case 'thermo':
          rc = temperatureOf(device.data.state) ?? -270;
          break;
        case 'hydro':
          rc = humidityOf(device.data.state) ?? 0;
          break;
        case 'contact':
          rc = (isContactDetected(device.data.state))
            ? platform.api.hap.Characteristic.ContactSensorState.CONTACT_DETECTED
            : platform.api.hap.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED;
          break;
        default:
          if (isLeak(device.data.state)) {
            rc = platform.api.hap.Characteristic.LeakDetected.LEAK_DETECTED;
          }
          break;
      }
      const temp = temperatureOf(device.data.state);
      const humidity = humidityOf(device.data.state);
      this.logDeviceState(device, `Leak: ${leakText(device.data.state)}, Battery: ${device.data.state.battery}, ` +
        `${(device.type === 'MultiCapsLeakSensor') ? 'Temp' : 'DevTemp'}: ${temp}\u00B0C ` +
        `(${((temp ?? 0) * 9 / 5 + 32).toFixed(1)}\u00B0F)` +
        ((humidity !== undefined) ? `, Humidity: ${humidity}%` : ''));
    } else {
      platform.log.error(`[${device.deviceMsgName}] Device offline or other error`);
      device.errorState = true;
      this.leakService
        .updateCharacteristic(platform.Characteristic.StatusActive, false)
        .updateCharacteristic(platform.Characteristic.StatusFault, true);
    }
  } catch (e) {
    const msg = (e instanceof Error) ? e.stack : e;
    platform.log.error('Error in LeakDevice handleGet' + platform.reportError + msg);
  } finally {
    releaseSemaphore();
  }
  return (rc);
}

/***********************************************************************
 * mqttLeakSensor
 *
 *  {
 *    "event": "LeakSensor.Report",
 *    "time": 1658507785659,
 *    "msgid": "1658507785658",
 *    "data": {
 *      "sensorMode": "WaterLeak",
 *      "supportChangeMode": false,
 *      "state": "normal",
 *      "battery": 3,
 *      "interval": 20,
 *      "version": "030d",
 *      "devTemperature": 27,
 *      "loraInfo": {
 *        "signal": -77,
 *        "gatewayId": "abcdef1234567890",
 *        "gateways": 1
 *      },
 *      "stateChangedAt": 1656491747469
 *    },
 *    "deviceId": "abcdef1234567890"
 *  }
 */
export async function mqttLeakSensor(this: YoLinkPlatformAccessory, message): Promise<void> {
  const platform: YoLinkHomebridgePlatform = this.platform;
  const device: YoLinkDevice = this.accessory.context.device;
  // serialize access to device data.
  const releaseSemaphore = await device.semaphore.acquire();
  try {
    device.updateTime = Math.floor(new Date().getTime() / 1000) + device.config.refreshAfter;
    const mqttMessage = `MQTT: ${message.event} for device ${device.deviceMsgName}`;
    const event = message.event.split('.');
    const batteryMsg = (device.hasBattery && message.data.battery) ? `, Battery: ${message.data.battery}` : '';
    const alertMsg = (message.data.alertType) ? `, Alert: ${message.data.alertType}`
      : (Array.isArray(message.data.alarm) && message.data.alarm.length) ? `, Alarm: ${message.data.alarm.join(', ')}` : '';
    const msgTemp = temperatureOf(message.data);
    const msgHumidity = humidityOf(message.data);
    const devTempMsg = (msgTemp !== undefined) ? `, ${(device.type === 'MultiCapsLeakSensor') ? 'Temp' : 'DevTemp'}: ${msgTemp}\u00B0C ` +
      `(${(msgTemp * 9 / 5 + 32).toFixed(1)}\u00B0F)` : '';
    const humidityMsg = (msgHumidity !== undefined) ? `, Humidity: ${msgHumidity}%` : '';

    switch (event[1]) {
      case 'getState':
        // MultiCapsLeakSensor getState messages carry the same data shape as its
        // Alert, StatusChange and Report messages, so handle them the same way.
        if (device.type !== 'MultiCapsLeakSensor') {
          platform.log.warn(mqttMessage + ' not supported.' + platform.reportError + JSON.stringify(message));
          break;
        }
      // falls through
      case 'Alert':
      // falls through
      case 'StatusChange':
      // falls through
      case 'Report':
        if (!device.data) {
          // in rare conditions (error conditions returned from YoLink) data object will be undefined or null.
          platform.log.warn(`Device ${device.deviceMsgName} has no data field, is device offline?`);
          this.leakService
            .updateCharacteristic(platform.Characteristic.StatusFault, true);
          break;
        }
        // if we received a message then device must be online
        device.data.online = true;
        // Merge received data into existing data object
        Object.assign(device.data.state, message.data);
        if (!message.data.reportAt) {
          // mqtt data does not include a report time, so merging the objects leaves current
          // unchanged. As we use this to control when to log new data, update the time string.
          device.data.reportAt = device.reportAtTime.toISOString();
        }
        this.logDeviceState(device, `Leak: ${leakText(device.data.state)}${alertMsg}${batteryMsg}${devTempMsg}${humidityMsg} ` +
          `(MQTT: ${message.event})`);
        if (device.config.leakAsContact) {
          this.leakService
            .updateCharacteristic(platform.Characteristic.ContactSensorState,
              isLeak(device.data.state)
                ? platform.api.hap.Characteristic.ContactSensorState.CONTACT_DETECTED
                : platform.api.hap.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED);
        } else {
          this.leakService
            .updateCharacteristic(platform.Characteristic.LeakDetected,
              isLeak(device.data.state)
                ? platform.api.hap.Characteristic.LeakDetected.LEAK_DETECTED
                : platform.api.hap.Characteristic.LeakDetected.LEAK_NOT_DETECTED);
        }
        {
          // A disconnected probe can't sense water, so report it as a fault.
          const detectorError = hasDetectorError(device.data.state);
          if (detectorError !== Boolean(this.leakService.getCharacteristic(platform.Characteristic.StatusFault).value)) {
            if (detectorError) {
              platform.log.warn(`[${device.deviceMsgName}] Detector error reported, is the probe disconnected?`);
            } else {
              platform.log.info(`[${device.deviceMsgName}] Detector error cleared`);
            }
          }
          this.leakService
            .updateCharacteristic(platform.Characteristic.StatusActive, true)
            .updateCharacteristic(platform.Characteristic.StatusFault, detectorError);
        }
        if (msgTemp !== undefined) {
          this.thermoService?.updateCharacteristic(platform.Characteristic.CurrentTemperature, msgTemp);
        }
        if (msgHumidity !== undefined) {
          this.hydroService?.updateCharacteristic(platform.Characteristic.CurrentRelativeHumidity, msgHumidity);
        }
        break;
      default:
        platform.log.warn(mqttMessage + ' not supported.' + platform.reportError + JSON.stringify(message));
    }
  } catch (e) {
    const msg = (e instanceof Error) ? e.stack : e;
    platform.log.error('Error in mqttLeakSensor' + platform.reportError + msg);
  } finally {
    releaseSemaphore();
  }
}
