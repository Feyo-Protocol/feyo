( function ( blocks, blockEditor, components, element, serverSideRender ) {
	const el = element.createElement;
	const { InspectorControls, useBlockProps } = blockEditor;
	const { PanelBody, TextControl } = components;
	const ServerSideRender = serverSideRender.ServerSideRender || serverSideRender.default || serverSideRender;

	blocks.registerBlockType( 'feyo/testnet-request', {
		edit: function Edit( props ) {
			const blockProps = useBlockProps();
			const setAttribute = function ( name, value ) {
				props.setAttributes( { [ name ]: value } );
			};
			const fields = [
				[ 'recipient', 'Recipient public address', '' ],
				[ 'amount', 'Exact amount', 'Keep the amount as a decimal string.' ],
				[ 'asset', 'Asset code', 'Use XLM for native XLM.' ],
				[ 'issuer', 'Asset issuer', 'Required for an issued asset.' ],
				[ 'label', 'Label', 'Optional text shown above the request.' ],
			];

			return el(
				'div',
				blockProps,
				el(
					InspectorControls,
					null,
					el(
						PanelBody,
						{ title: 'Feyo payment details', initialOpen: true },
						fields.map( function ( field ) {
							return el( TextControl, {
								key: field[ 0 ],
								label: field[ 1 ],
								help: field[ 2 ],
								value: props.attributes[ field[ 0 ] ] || '',
								onChange: function ( value ) {
									setAttribute( field[ 0 ], value );
								},
							} );
						} )
					)
				),
				el( ServerSideRender, {
					block: 'feyo/testnet-request',
					attributes: props.attributes,
				} )
			);
		},
		save: function () {
			return null;
		},
	} );
} )(
	window.wp.blocks,
	window.wp.blockEditor,
	window.wp.components,
	window.wp.element,
	window.wp.serverSideRender
);
