import assert from 'node:assert/strict';
import test from 'node:test';
import * as hap from '@homebridge/hap-nodejs';
import { initThermoHydroDevice, mqttThermoHydroDevice } from '../dist/thermoHydroDevice.js';

function createFixture() {
  const accessory = new hap.Accessory('Sensor', hap.uuid.generate('thermo-hydro-test'));
  const device = {
    name: 'Sensor',
    deviceId: 'test',
    deviceMsgName: 'Sensor',
    config: { temperatureAsThermostat: true, refreshAfter: 60 },
    data: { online: true, state: { temperature: 21, humidity: 50, alarm: {} } },
    reportAtTime: new Date(),
    semaphore: { acquire: async () => () => {} },
  };
  accessory.context = { device };
  const platform = {
    Service: hap.Service,
    Characteristic: hap.Characteristic,
    log: {
      info() {},
      warn() {},
      error(message) {
        throw new Error(message);
      },
    },
    liteLog() {},
  };
  const instance = {
    platform,
    accessory,
    async refreshDataTimer(callback) {
      await callback();
    },
    async checkDeviceState() {
      return device.data;
    },
    logDeviceState() {},
  };
  return { accessory, device, instance };
}

test('thermostat is optional and retains the temperature sensor through updates and option changes', async () => {
  const { accessory, device, instance } = createFixture();
  await initThermoHydroDevice.call(instance);
  const sensor = accessory.getService(hap.Service.TemperatureSensor);
  const thermostat = accessory.getService(hap.Service.Thermostat);
  assert.ok(sensor);
  assert.ok(thermostat);

  await mqttThermoHydroDevice.call(instance, {
    event: 'THSensor.Report',
    data: { temperature: -15, humidity: 60, alarm: {} },
  });
  assert.equal(sensor.getCharacteristic(hap.Characteristic.CurrentTemperature).value, -15);
  assert.equal(thermostat.getCharacteristic(hap.Characteristic.CurrentTemperature).value, -15);

  device.config.temperatureAsThermostat = false;
  await initThermoHydroDevice.call(instance);
  assert.equal(accessory.getService(hap.Service.TemperatureSensor), sensor);
  assert.equal(accessory.getService(hap.Service.Thermostat), undefined);

  device.config.temperatureAsThermostat = true;
  await initThermoHydroDevice.call(instance);
  assert.equal(accessory.getService(hap.Service.TemperatureSensor), sensor);
  assert.ok(accessory.getService(hap.Service.Thermostat));
});

test('hiding the temperature sensor still permits the optional thermostat', async () => {
  const { accessory, device, instance } = createFixture();
  await initThermoHydroDevice.call(instance);
  device.config.hide = 'thermo';
  const restartedInstance = { ...instance, thermoService: undefined, thermostatService: undefined };
  await initThermoHydroDevice.call(restartedInstance);
  assert.equal(accessory.getService(hap.Service.TemperatureSensor), undefined);
  assert.ok(accessory.getService(hap.Service.Thermostat));
});
