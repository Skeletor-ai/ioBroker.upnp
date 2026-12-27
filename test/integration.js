const path = require('path');
const http = require('http');
const { tests } = require('@iobroker/testing');
const { expect } = require('chai');

const DEVICE_XML = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
	<specVersion><major>1</major><minor>0</minor></specVersion>
	<device>
		<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
		<friendlyName>TestRenderer</friendlyName>
		<manufacturer>ioBroker</manufacturer>
		<modelName>Test</modelName>
		<UDN>uuid:11111111-2222-3333-4444-555555555555</UDN>
		<serviceList>
			<service>
				<serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
				<serviceId>urn:upnp-org:serviceId:RenderingControl</serviceId>
				<SCPDURL>/rc.xml</SCPDURL>
				<controlURL>/rc/control</controlURL>
				<eventSubURL>/rc/event</eventSubURL>
			</service>
		</serviceList>
	</device>
</root>`;

const SCPD_XML = `<?xml version="1.0"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
	<specVersion><major>1</major><minor>0</minor></specVersion>
	<actionList>
		<action>
			<name>SetVolume</name>
			<argumentList>
				<argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
				<argument><name>Channel</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Channel</relatedStateVariable></argument>
				<argument><name>DesiredVolume</name><direction>in</direction><relatedStateVariable>Volume</relatedStateVariable></argument>
			</argumentList>
		</action>
	</actionList>
	<serviceStateTable>
		<stateVariable sendEvents="yes"><name>LastChange</name><dataType>string</dataType></stateVariable>
		<stateVariable sendEvents="no">
			<name>Volume</name><dataType>ui2</dataType>
			<allowedValueRange><minimum>0</minimum><maximum>100</maximum><step>1</step></allowedValueRange>
		</stateVariable>
		<stateVariable sendEvents="no">
			<name>A_ARG_TYPE_Channel</name><dataType>string</dataType>
			<allowedValueList><allowedValue>Master</allowedValue><allowedValue>LF</allowedValue></allowedValueList>
		</stateVariable>
		<stateVariable sendEvents="no"><name>A_ARG_TYPE_InstanceID</name><dataType>ui4</dataType></stateVariable>
	</serviceStateTable>
</scpd>`;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
	defineAdditionalTests({ suite }) {
		suite('Object creation for a discovered device', getHarness => {
			let server;
			let port;

			before(async () => {
				server = http.createServer((req, res) => {
					if (req.url === '/desc.xml') {
						res.writeHead(200, { 'Content-Type': 'text/xml' });
						res.end(DEVICE_XML);
					} else if (req.url === '/rc.xml') {
						res.writeHead(200, { 'Content-Type': 'text/xml' });
						res.end(SCPD_XML);
					} else {
						res.writeHead(404);
						res.end();
					}
				});
				await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
				port = server.address().port;
			});

			after(() => server && server.close());

			it('does not create A_ARG_TYPE states and stores their type info at the arguments', async function () {
				this.timeout(60000);
				const harness = getHarness();
				await harness.changeAdapterConfig('upnp', {
					native: {
						enableAutoDiscover: false,
						enableAutoSubscription: false,
						rootXMLurl: `http://127.0.0.1:${port}/desc.xml`,
					},
				});
				await harness.startAdapterAndWait();
				await wait(15000);

				const objects = await harness.objects.getObjectListAsync({
					startkey: 'upnp.0.',
					endkey: 'upnp.0.\u9999',
				});
				const ids = objects.rows.map(row => row.id);
				const byId = Object.fromEntries(objects.rows.map(row => [row.id, row.value]));

				const volume = ids.find(id => id.endsWith('.RenderingControl.Volume'));
				expect(volume, `Volume state missing in ${ids.join(', ')}`).to.be.a('string');
				expect(ids.filter(id => id.includes('A_ARG_TYPE_'))).to.deep.equal([]);

				const channelArg = byId[ids.find(id => id.endsWith('.SetVolume.Channel'))];
				expect(channelArg.native.dataType).to.equal('string');
				expect(channelArg.common.states).to.deep.equal({ Master: 'Master', LF: 'LF' });

				const volumeArg = byId[ids.find(id => id.endsWith('.SetVolume.DesiredVolume'))];
				expect(volumeArg.native.maximum).to.equal('100');

				const alive = ids.find(id => id.endsWith('.Alive'));
				expect(alive).to.be.a('string');
				expect(ids).to.include(alive.replace(/\.Alive$/, '.Unreachable'));
				expect(byId[alive.replace(/\.Alive$/, '.Unreachable')].common.role).to.equal(
					'indicator.maintenance.unreach',
				);
			});
		});

		suite('Cleanup of objects created by older versions', getHarness => {
			const base = 'upnp.0.Old.MediaRenderer';
			const service = `${base}.RenderingControl`;

			it('removes A_ARG_TYPE states, migrates their type info and adds Unreachable', async function () {
				this.timeout(60000);
				const harness = getHarness();
				const state = (common, native = {}) => ({
					type: 'state',
					common: { read: true, write: true, ...common },
					native,
				});

				await harness.objects.setObjectAsync(
					`${service}.A_ARG_TYPE_Channel`,
					state(
						{ name: 'A_ARG_TYPE_Channel', type: 'string', role: 'state' },
						{
							name: 'A_ARG_TYPE_Channel',
							sendEvents: 'no',
							allowedValues: 'Master LF',
						},
					),
				);
				await harness.objects.setObjectAsync(
					`${service}.A_ARG_TYPE_InstanceID`,
					state(
						{
							name: 'A_ARG_TYPE_InstanceID',
							type: 'number',
							role: 'state',
							custom: { 'history.0': { enabled: true } },
						},
						{ name: 'A_ARG_TYPE_InstanceID', sendEvents: 'no' },
					),
				);
				await harness.objects.setObjectAsync(
					`${service}.SetVolume.Channel`,
					state(
						{ name: 'Channel', type: 'string', role: 'state.argument.in' },
						{
							direction: 'in',
							relatedStateVariable: 'A_ARG_TYPE_Channel',
							argumentNumber: 2,
							name: 'Channel',
						},
					),
				);
				await harness.objects.setObjectAsync(
					`${base}.Alive`,
					state({ name: 'Alive', type: 'boolean', role: 'indicator.reachable', write: false }),
				);
				await harness.states.setStateAsync(`${base}.Alive`, { val: true, ack: true });

				await harness.changeAdapterConfig('upnp', {
					native: { enableAutoDiscover: false, enableAutoSubscription: false, rootXMLurl: '' },
				});
				await harness.startAdapterAndWait();
				await wait(5000);

				expect(await harness.objects.getObjectAsync(`${service}.A_ARG_TYPE_Channel`)).to.equal(null);
				expect(await harness.objects.getObjectAsync(`${service}.A_ARG_TYPE_InstanceID`)).to.be.an('object');

				const arg = await harness.objects.getObjectAsync(`${service}.SetVolume.Channel`);
				expect(arg.native.dataType).to.equal('string');
				expect(arg.native.allowedValues).to.deep.equal(['Master', 'LF']);
				expect(arg.common.states).to.deep.equal({ Master: 'Master', LF: 'LF' });

				const unreachable = await harness.objects.getObjectAsync(`${base}.Unreachable`);
				expect(unreachable.common.role).to.equal('indicator.maintenance.unreach');
				const unreachableState = await harness.states.getStateAsync(`${base}.Unreachable`);
				expect(unreachableState.val).to.equal(false);
			});
		});
	},
});
