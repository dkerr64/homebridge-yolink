/***********************************************************************
 * YoLink temperature / humidity sensor device support
 *
 * Copyright (c) 2022-2026 David Kerr
 *
 */

import { PlatformAccessory, CharacteristicValue } from 'homebridge';
import { YoLinkHomebridgePlatform, YoLinkDevice } from './platform';
import { YoLinkPlatformAccessory } from './platformAccessory';

/***********************************************************************
 * initThermoHydroDevice
 * Initialize the temperature and humidity device services.
 */
export async function initThermoHydroDevice(this: YoLinkPlatformAccessory): Promise<void> {
  const platform: YoLinkHomebridgePlatform = this.platform;
  const accessory: PlatformAccessory = this.accessory;
  const device: YoLinkDevice = accessory.context.device;

  if (String(device.config.hide).toLowerCase() === 'thermo') {
    platform.log.info(`[${device.deviceMsgName}] Hide Thermometer service because config.[${device.deviceId}].hide is set to "thermo"`);
    accessory.removeService(accessory.getService(platform.Service.TemperatureSensor)!);
  } else {
    // Not trying to hide the thermometer service.
    this.thermoService = accessory.getService(platform.Service.TemperatureSensor)
      || accessory.addService(platform.Service.TemperatureSensor);
    this.thermoService.setCharacteristic(platform.Characteristic.Name, device.name);
  }

  if (String(device.config.hide).toLowerCase() === 'hydro') {
    platform.log.info(`[${device.deviceMsgName}] Hide Hydrometer service because config.[${device.deviceId}].hide is set to "hydro"`);
    accessory.removeService(accessory.getService(platform.Service.HumiditySensor)!);
  } else {
    // Not trying to hide the hydrometer service.
    this.hydroService = accessory.getService(platform.Service.HumiditySensor)
      || accessory.addService(platform.Service.HumiditySensor);
    this.hydroService.setCharacteristic(platform.Characteristic.Name, device.name);
  }

  if (device.config.thermoAsThermostat) {
    platform.log.info(`[${device.deviceMsgName}] Show temperature as thermostat because config.[${device.deviceId}].thermoAsThermostat is true`);
    this.thermostatService = accessory.getService(platform.Service.Thermostat)
      || accessory.addService(platform.Service.Thermostat);
    this.thermostatService.setCharacteristic(platform.Characteristic.Name, device.name);
    this.thermostatService.setPrimaryService(true);
    initReadOnlyThermostat.bind(this)();
  } else {
    const thermostatService = accessory.getService(platform.Service.Thermostat);
    if (thermostatService) {
      platform.log.info(`[${device.deviceMsgName}] Hide Thermostat service because config.[${device.deviceId}].thermoAsThermostat is false`);
      accessory.removeService(thermostatService);
    }
  }

  // Call get handler to initialize data fields to current state and set
  // timer to regularly update the data.
  await this.refreshDataTimer(handleGetBlocking.bind(this, 'both'));

  // Once we have initial data, setup all the Homebridge handlers
  this.thermoService?.getCharacteristic(platform.Characteristic.CurrentTemperature)
    .onGet(handleGet.bind(this, 'thermo'));
  this.thermostatService?.getCharacteristic(platform.Characteristic.CurrentTemperature)
    .onGet(handleGet.bind(this, 'thermo'));
  this.hydroService?.getCharacteristic(platform.Characteristic.CurrentRelativeHumidity)
    .onGet(handleGet.bind(this, 'hydro'));
}

/***********************************************************************
 * initReadOnlyThermostat
 * Thermostat that is always Off, ignores changes to mode and target temperature.
 */
function initReadOnlyThermostat(this: YoLinkPlatformAccessory): void {
  const platform: YoLinkHomebridgePlatform = this.platform;
  const device: YoLinkDevice = this.accessory.context.device;
  const targetTemperature = (): number =>
    Math.min(38, Math.max(10, device.data?.state?.temperature ?? 10));

  this.thermostatService.addOptionalCharacteristic(platform.Characteristic.StatusActive);
  this.thermostatService.addOptionalCharacteristic(platform.Characteristic.StatusFault);

  this.thermostatService.getCharacteristic(platform.Characteristic.CurrentHeatingCoolingState)
    .setProps({ validValues: [platform.Characteristic.CurrentHeatingCoolingState.OFF] })
    .onGet(() => platform.Characteristic.CurrentHeatingCoolingState.OFF);
  this.thermostatService.getCharacteristic(platform.Characteristic.TargetHeatingCoolingState)
    .setProps({ validValues: [platform.Characteristic.TargetHeatingCoolingState.OFF] })
    .onGet(() => platform.Characteristic.TargetHeatingCoolingState.OFF)
    .onSet((value) => {
      platform.log.info(`[${device.deviceMsgName}] Ignoring request to set thermostat mode (${value}), thermostat is read-only`);
      setTimeout(() => {
        this.thermostatService.updateCharacteristic(platform.Characteristic.TargetHeatingCoolingState,
          platform.Characteristic.TargetHeatingCoolingState.OFF);
      }, 100);
    });
  this.thermostatService.getCharacteristic(platform.Characteristic.TargetTemperature)
    .setProps({ minValue: 10, maxValue: 38, minStep: 0.1 })
    .onGet(targetTemperature)
    .onSet((value) => {
      platform.log.info(`[${device.deviceMsgName}] Ignoring request to set target temperature (${value}), thermostat is read-only`);
      setTimeout(() => {
        this.thermostatService.updateCharacteristic(platform.Characteristic.TargetTemperature, targetTemperature());
      }, 100);
    });
  this.thermostatService.updateCharacteristic(
    platform.Characteristic.CurrentHeatingCoolingState,
    platform.Characteristic.CurrentHeatingCoolingState.OFF,
  );
  this.thermostatService.updateCharacteristic(
    platform.Characteristic.TargetHeatingCoolingState,
    platform.Characteristic.TargetHeatingCoolingState.OFF,
  );
  this.thermostatService.updateCharacteristic(
    platform.Characteristic.TargetTemperature,
    targetTemperature(),
  );
  this.thermostatService.updateCharacteristic(platform.Characteristic.StatusActive, true);
  this.thermostatService.updateCharacteristic(platform.Characteristic.StatusFault, false);
}

/***********************************************************************
 * handleGet
 *
 * This is an example of JSON object returned.
 * The only alarm state we can act on is the low battery, HomeKit does not
 * have alarm/alert state for high/low temperature or humidity, that would
 * be handled internally within HomeKit based on data returned.
 *
 *  {
 *    "online": true,
 *    "state": {
 *      "alarm": {
 *        "lowBattery": false,
 *        "lowTemp": false,
 *        "highTemp": false,
 *        "lowHumidity": false,
 *        "highHumidity": false,
 *        "period": false,
 *        "code": 0
 *      },
 *      "battery": 4,
 *      "batteryType": "Li",
 *      "humidity": 47.2,
 *      "humidityCorrection": 0,
 *      "humidityLimit": {
 *        "max": 50,
 *        "min": 0
 *      },
 *      "interval": 10,
 *      "mode": "f",
 *      "state": "normal",
 *      "tempCorrection": 0,
 *      "tempLimit": {
 *        "max": 35,
 *        "min": 18
 *      },
 *      "temperature": 25.4,
 *      "version": "0508"
 *    },
 *    "deviceId": "abcdef1234567890",
 *    "reportAt": "2022-07-22T15:32:15.899Z"
 *  }
 */
async function handleGet(this: YoLinkPlatformAccessory, sensor = 'thermo'): Promise<CharacteristicValue> {
  // wrapping the semaphone blocking function so that we return to Homebridge immediately
  // even if semaphore not available.
  const platform: YoLinkHomebridgePlatform = this.platform;
  const device: YoLinkDevice = this.accessory.context.device;
  handleGetBlocking.bind(this, sensor)()
    .then((v) => {
      if (sensor === 'hydro') {
        this.hydroService.updateCharacteristic(platform.Characteristic.CurrentRelativeHumidity, v);
      } else {
        this.thermoService?.updateCharacteristic(platform.Characteristic.CurrentTemperature, v);
        this.thermostatService?.updateCharacteristic(platform.Characteristic.CurrentTemperature, v);
      }
    });
  // Return current state of the device pending completion of the blocking function
  return ((sensor === 'hydro')
    ? (device.data?.state?.humidity ?? 0)
    : (device.data?.state?.temperature ?? -270));
}

async function handleGetBlocking(this: YoLinkPlatformAccessory, sensor = 'thermo'): Promise<CharacteristicValue> {
  const platform: YoLinkHomebridgePlatform = this.platform;
  const device: YoLinkDevice = this.accessory.context.device;
  // serialize access to device data.
  const releaseSemaphore = await device.semaphore.acquire();
  // 'hydro' or 'thermo' use -270 as the minimum accepted value for temperature default
  let rc = (sensor === 'hydro') ? 0 : -270;
  try {
    if (await this.checkDeviceState(platform, device) && device.data.online) {
      this.logDeviceState(device, `Temperature ${device.data.state.temperature}\u00B0C ` +
        `(${(device.data.state.temperature * 9 / 5 + 32).toFixed(1)}\u00B0F), Humidity ${device.data.state.humidity}, ` +
        `Battery: ${device.data.state.battery} (Requested: ${sensor})`);
      this.thermoService?.updateCharacteristic(platform.Characteristic.StatusActive, true);
      this.thermoService?.updateCharacteristic(platform.Characteristic.StatusFault, false);
      this.hydroService?.updateCharacteristic(platform.Characteristic.StatusActive, true);
      this.hydroService?.updateCharacteristic(platform.Characteristic.StatusFault, false);
      this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusActive, true);
      this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusFault, false);
      this.thermostatService?.updateCharacteristic(
        platform.Characteristic.CurrentTemperature,
        device.data.state.temperature,
      );
      this.thermostatService?.updateCharacteristic(
        platform.Characteristic.TargetTemperature,
        Math.min(38, Math.max(10, device.data.state.temperature ?? 10)),
      );
      if (device.data.state?.alarm?.lowBattery) {
        platform.log.warn(`Device ${device.deviceMsgName} reports low battery`);
      }
      rc = (sensor === 'hydro') ? device.data.state.humidity : device.data.state.temperature;
    } else {
      platform.log.error(`[${device.deviceMsgName}] Device offline or other error`);
      device.errorState = true;
      this.thermoService?.updateCharacteristic(platform.Characteristic.StatusActive, false);
      this.thermoService?.updateCharacteristic(platform.Characteristic.StatusFault, true);
      this.hydroService?.updateCharacteristic(platform.Characteristic.StatusActive, false);
      this.hydroService?.updateCharacteristic(platform.Characteristic.StatusFault, true);
      this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusActive, false);
      this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusFault, true);
    }
  } catch (e) {
    const msg = (e instanceof Error) ? e.stack : e;
    platform.log.error('Error in ThermoHydroDevice handleGet' + platform.reportError + msg);
  } finally {
    releaseSemaphore();
  }
  return (rc);
}

/***********************************************************************
 * mqttThermoHydroDevice
 * Handle message received from MQTT server.
 *
 * This is an example of JSON object returned.
 * The only alarm state we can act on is the low battery, HomeKit does not
 * have alarm/alert state for high/low temperature or humidity, that would
 * be handled internally within HomeKit based on data returned.
 *  {
 *    "event": "THSensor.Report",
 *    "time": 1658507535922,
 *    "msgid": "1658507535922",
 *    "data": {
 *      "state": "normal",
 *      "alarm": {
 *        "lowBattery": false,
 *        "lowTemp": false,
 *        "highTemp": false,
 *        "lowHumidity": false,
 *        "highHumidity": false,
 *        "period": false,
 *        "code": 0
 *      },
 *      "battery": 4,
 *      "mode": "f",
 *      "interval": 10,
 *      "temperature": 25.5,
 *      "humidity": 48.1,
 *      "tempLimit": {
 *        "max": 35,
 *        "min": 18
 *      },
 *      "humidityLimit": {
 *        "max": 50,
 *        "min": 0
 *      },
 *      "tempCorrection": 0,
 *      "humidityCorrection": 0,
 *      "version": "0508",
 *      "batteryType": "Li",
 *      "loraInfo": {
 *        "signal": -64,
 *        "gatewayId": "abcdef1234567890",
 *        "gateways": 1
 *      }
 *    },
 *    "deviceId": "abcdef1234567890"
 *  }
 *
 * The newer X3 family of sensors (e.g. YS8004, YS8006, YS8008) push DataRecord
 * events. Each DataRecord carries an array of one or more historical samples,
 * oldest first. For these devices DataRecord is frequently the only push the
 * plugin receives, so we extract the newest sample and treat it as the current
 * state. See https://github.com/dkerr64/homebridge-yolink/issues/62
 * {
 *   "event": "THSensor.DataRecord",
 *   "time": 1665651601414,
 *   "msgid": "1665651601414",
 *   "data": {
 *     "records": [{
 *       "temperature": 29.2,
 *       "humidity": 63.9,
 *       "time": "2022-10-13T08:50:01.000Z"
 *     }]
 *   },
 *   "deviceId": "abcdef1234567890"
 * }
 * 
 * The newer X3 sensor also sends a getState..
 * {
 *  "code": "000000",
 *  "time": 1665666280911,
 *  "msgid": 1665666280911,
 *  "method": "THSensor.getState",
 *  "desc": "Success",
 *  "data": {
 *    "online": true,
 *    "state": {
 *      "alarm": {
 *        "lowBattery": false,
 *        "lowTemp": false,
 *        "highTemp": false,
 *        "lowHumidity": false,
 *        "highHumidity": false,
 *        "period": false,
 *        "code": 0
 *      },
 *      "battery": 4,
 *      "batteryType": "Li",
 *      "humidity": 63.8,
 *      "humidityCorrection": 0,
 *      "humidityLimit": {
 *        "max": 100,
 *        "min": 0
 *      },
 *      "interval": 0,
 *      "mode": "c",
 *      "recordInterval": 10,
 *      "state": "normal",
 *      "tempCorrection": 0,
 *      "tempLimit": {
 *        "max": 35,
 *        "min": 18
 *      },
 *      "temperature": 28.9,
 *      "version": "0602"
 *    },
 *    "deviceId": "d88b4c0100xxxxxx",
 *    "reportAt": "2022-10-13T12:50:01.000Z"
 *  }
 * }
 */
export async function mqttThermoHydroDevice(this: YoLinkPlatformAccessory, message): Promise<void> {
  const platform: YoLinkHomebridgePlatform = this.platform;
  const device: YoLinkDevice = this.accessory.context.device;
  // serialize access to device data.
  const releaseSemaphore = await device.semaphore.acquire();
  try {
    device.updateTime = Math.floor(new Date().getTime() / 1000) + device.config.refreshAfter;
    const mqttMessage = `MQTT: ${message.event} for device ${device.deviceMsgName}`;
    const event = message.event.split('.');
    const batteryMsg = (device.hasBattery) ? ((message.data?.battery) ? `, Battery: ${message.data?.battery}` :
      (message.data?.state?.battery) ? `, Battery: ${message.data?.state?.battery}` : '') : '';
    const alertMsg = (message.data?.alertType) ? `, Alert: ${message.data?.alertType}` : '';

    switch (event[1]) {
      case 'getState':
        // getState is similar to Report but the data is nested under a "state" object
        // for ease of handling we will copy up the ones we care about to the "data" level
        message.data.temperature = message.data.state.temperature;
        message.data.humidity = message.data.state.humidity;
        message.data.battery = message.data.state.battery;
        message.data.alarm = message.data.state.alarm;
      // Now we sohould be able to handle the message as if it was a "Report"
      // falls through
      case 'Alert':
      // I can see no way in HomeKit documentation for a thermo/hydro sensor
      // to generate an alert.  I think bounds testing / alerting all has to be
      // handled within HomeKit.
      // falls through
      case 'Report':
        if (!device.data) {
          // in rare conditions (error conditions returned from YoLink) data object will be undefined or null.
          platform.log.warn(`Device ${device.deviceMsgName} has no data field, is device offline?`);
          break;
        }
        // if we received a message then device must be online
        device.data.online = true;
        // Merge received data into existing data object
        Object.assign(device.data.state, message.data);
        if (!message.data.reportAt) {
          // mqtt data does not include a report time, so merging the objects leaves current
          // unchanged, update the time string.
          device.data.reportAt = device.reportAtTime.toISOString();
        }
        this.logDeviceState(device, `Temperature ${message.data.temperature}\u00B0C ` +
          `(${(message.data.temperature * 9 / 5 + 32).toFixed(1)}\u00B0F), ` +
          `Humidity ${message.data.humidity}${alertMsg}${batteryMsg} (MQTT: ${message.event})`);

        this.thermoService?.updateCharacteristic(platform.Characteristic.CurrentTemperature, message.data.temperature);
        this.thermostatService?.updateCharacteristic(platform.Characteristic.CurrentTemperature, message.data.temperature);
        this.thermostatService?.updateCharacteristic(
          platform.Characteristic.TargetTemperature,
          Math.min(38, Math.max(10, message.data.temperature ?? 10)),
        );
        this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusActive, true);
        this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusFault, false);
        this.hydroService?.updateCharacteristic(platform.Characteristic.CurrentRelativeHumidity, message.data.humidity);
        if (message.data.alarm.lowBattery) {
          platform.log.warn(`Device ${device.deviceMsgName} reports low battery`);
        }
        break;
      case 'DataRecord': {
        // X3 family THSensors (e.g. YS8004, YS8006, YS8008) often push DataRecord
        // rather than Report; without handling this the value in HomeKit stays
        // stuck on the last Report (or last refresh poll) until the next refresh.
        // Each DataRecord carries an array of samples; we take the newest.
        // See https://github.com/dkerr64/homebridge-yolink/issues/62
        if (!device.data) {
          platform.log.warn(`Device ${device.deviceMsgName} has no data field, is device offline?`);
          break;
        }
        const records = message.data?.records;
        if (!Array.isArray(records) || records.length === 0) {
          platform.liteLog(mqttMessage + ' (no records in payload) ' + JSON.stringify(message, null, 2));
          break;
        }
        // Some X3 sensors intermittently push a DataRecord whose samples are all
        // zero and stamped with an epoch-0 timestamp (1970-01-01T00:00:00.000Z).
        // Applying those would pin CurrentTemperature to 0°C until the next good
        // report. Drop samples with a missing/invalid/epoch-0 timestamp, and if
        // none remain, ignore the event and hold the last good value. We key off
        // the bad timestamp rather than a zero temperature because 0°C is a
        // legitimate reading for the freezer/outdoor sensors served by this same
        // code path.
        const valid = records.filter((r) => {
          const t = new Date(r.time).getTime();
          return Number.isFinite(t) && t > 0;
        });
        if (valid.length === 0) {
          platform.log.warn(`${device.deviceMsgName} DataRecord rejected: all ${records.length} ` +
            'sample(s) have epoch-0/invalid timestamps, holding last value ' + JSON.stringify(message.data));
          break;
        }
        const latest = valid.reduce((a, b) =>
          new Date(b.time).getTime() > new Date(a.time).getTime() ? b : a);
        device.data.online = true;
        device.data.state.temperature = latest.temperature;
        device.data.state.humidity = latest.humidity;
        device.data.reportAt = latest.time ?? device.reportAtTime.toISOString();
        this.logDeviceState(device, `Temperature ${latest.temperature}°C ` +
          `(${(latest.temperature * 9 / 5 + 32).toFixed(1)}°F), ` +
          `Humidity ${latest.humidity}${batteryMsg} (MQTT: ${message.event})`);
        this.thermoService?.updateCharacteristic(platform.Characteristic.CurrentTemperature, latest.temperature);
        this.thermostatService?.updateCharacteristic(platform.Characteristic.CurrentTemperature, latest.temperature);
        this.thermostatService?.updateCharacteristic(
          platform.Characteristic.TargetTemperature,
          Math.min(38, Math.max(10, latest.temperature ?? 10)),
        );
        this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusActive, true);
        this.thermostatService?.updateCharacteristic(platform.Characteristic.StatusFault, false);
        this.hydroService?.updateCharacteristic(platform.Characteristic.CurrentRelativeHumidity, latest.humidity);
        break;
      }
      case 'setAlarm':
        // No equivalent for this in HomeKit
        platform.liteLog(mqttMessage + ' ' + JSON.stringify(message, null, 2));
        break;
      default:
        platform.log.warn(mqttMessage + ' not supported.' + platform.reportError + JSON.stringify(message, null, 2));
    }
  } catch (e) {
    const msg = (e instanceof Error) ? e.stack : e;
    platform.log.error('Error in mqttThermoHydroDevice' + platform.reportError + msg);
  } finally {
    releaseSemaphore();
  }
}
