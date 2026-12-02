const axios = require('axios');

// Dolphin cloud API, the "HA/V1" version (the one the Dolphin Home Assistant integration uses).
// The older V2 endpoints (getSecretKey + secretKey) answer every request with
// "authentication failed" since late 2026.
//   getAPIkey.php            email, password            -> API key (plain text)
//   getMainScreenData.php    deviceName, email, API_Key -> state
//   setFixedTemperature.php  + temperature              -> keep the water at this temperature
//   turnOnManually.php       + temperature              -> heat once until it reaches this temperature
//   turnOffManually.php / turnOffFixedTemperature.php
const API = 'https://api.dolphinboiler.com/HA/V1/'
const REQUEST_TIMEOUT = 10000

let log, apiKey

module.exports = function (platform) {
	log = platform.log
	let statePromise
	let keyPromise

	const getAPIKey = () => {
		if (apiKey)
			return Promise.resolve(apiKey)

		if (!keyPromise) {
			keyPromise = post('getAPIkey.php', { email: platform.email, password: platform.password })
				.then(data => {
					const key = typeof data === 'string' ? data.trim().replace(/^"|"$/g, '') : ''
					if (key.length < 20)
						throw new Error(`Login failed: ${JSON.stringify(data)}`)
					apiKey = key
					return apiKey
				})
				.finally(() => {
					keyPromise = null
				})
		}
		return keyPromise
	}

	// Calls an endpoint with the device and API key; logs in again once if the key has expired.
	const call = async (endpoint, deviceName, fields = {}) => {
		for (let attempt = 1; attempt <= 2; attempt++) {
			let key
			try {
				key = await getAPIKey()
			} catch (err) {
				log.easyDebug(`Can't get API key: ${err}`)
				throw err
			}
			try {
				return await post(endpoint, { deviceName, email: platform.email, API_Key: key, ...fields })
			} catch (err) {
				if (attempt === 1 && String(err).toLowerCase().includes('auth')) {
					apiKey = null
					continue
				}
				throw err
			}
		}
	}

	return {

		getState: async (deviceName) => {
			if (!statePromise) {
				statePromise = call('getMainScreenData.php', deviceName)
					.finally(() => {
						statePromise = null
					})
			}
			return statePromise
		},

		setFixedTemperature: async (deviceName, targetTemperature) => {
			return call('setFixedTemperature.php', deviceName, { temperature: targetTemperature || '' })
		},

		// The HA/V1 API heats to a temperature; for "N showers" pass that shower count's temperature.
		turnOn: async (deviceName, targetTemperature) => {
			return call('turnOnManually.php', deviceName, { temperature: targetTemperature || '' })
		},

		turnOff: async (deviceName) => {
			// Heat may come from a manual run or from a fixed temperature: stop both.
			await call('turnOffFixedTemperature.php', deviceName).catch(err => log.easyDebug(`turnOffFixedTemperature: ${err}`))
			return call('turnOffManually.php', deviceName)
		}
	}
}

const post = (endpoint, fields) => {
	return new Promise((resolve, reject) => {
		const config = {
			method: 'post',
			url: API + endpoint,
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			data: new URLSearchParams(fields).toString(),
			timeout: REQUEST_TIMEOUT
		}
		axios(config)
			.then(function (response) {
				const data = response.data
				if (data && data.Error) {
					reject(data.Error)
					return
				}
				log.easyDebug('Response:', endpoint === 'getAPIkey.php' ? '(API key)' : JSON.stringify(data))
				resolve(data)
			})
			.catch(function (error) {
				try {
					reject(error.toJSON().message)
				} catch (err) {
					reject(error)
				}
			})
	})
}
