<?php
// Run with WP-CLI against a clean WordPress install.

$failures = 0;

function feyo_wp_check( $condition, $name ) {
	global $failures;
	if ( ! $condition ) {
		$failures++;
		WP_CLI::warning( 'FAIL: ' . $name );
	}
}

$recipient = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
$attributes = array(
	'recipient' => $recipient,
	'amount'    => '3',
	'asset'     => 'XLM',
	'issuer'    => '',
	'label'     => 'Coffee',
);

feyo_wp_check( class_exists( 'WP_Block_Type_Registry' ), 'WordPress block registry is available' );
feyo_wp_check(
	WP_Block_Type_Registry::get_instance()->is_registered( 'feyo/testnet-request' ),
	'block is registered during WordPress initialization'
);
$block_type = WP_Block_Type_Registry::get_instance()->get_registered( 'feyo/testnet-request' );
$editor_handles = $block_type ? $block_type->editor_script_handles : array();
feyo_wp_check( ! empty( $editor_handles ), 'editor script is registered from block metadata' );
foreach ( $editor_handles as $editor_handle ) {
	$editor_script = wp_scripts()->query( $editor_handle, 'registered' );
	feyo_wp_check( false !== $editor_script, 'editor script dependencies are registered' );
	if ( false !== $editor_script ) {
		feyo_wp_check( in_array( 'wp-server-side-render', $editor_script->deps, true ), 'editor script declares its server preview dependency' );
	}
}
feyo_wp_check( shortcode_exists( 'feyo_request' ), 'shortcode is registered' );

$shortcode = sprintf(
	'[feyo_request recipient="%s" amount="%s" asset="%s" issuer="%s" label="%s"]',
	$attributes['recipient'],
	$attributes['amount'],
	$attributes['asset'],
	$attributes['issuer'],
	$attributes['label']
);
$block = serialize_block(
	array(
		'blockName'    => 'feyo/testnet-request',
		'attrs'        => $attributes,
		'innerBlocks'  => array(),
		'innerHTML'    => '',
		'innerContent' => array(),
	)
);
$shortcode_html = do_shortcode( $shortcode );
$block_html     = do_blocks( $block );
feyo_wp_check( $shortcode_html === $block_html, 'block and shortcode render identical request HTML' );
feyo_wp_check( false !== strpos( $block_html, 'Stellar Testnet, no real value.' ), 'block displays the Testnet notice' );
feyo_wp_check( false !== strpos( $block_html, '/app/requests#' ), 'block renders a Feyo request link' );

$issued_attributes = array_merge(
	$attributes,
	array(
		'asset'  => 'USD',
		'issuer' => 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
	)
);
$issued_shortcode = sprintf(
	'[feyo_request recipient="%s" amount="%s" asset="%s" issuer="%s" label="%s"]',
	$issued_attributes['recipient'],
	$issued_attributes['amount'],
	$issued_attributes['asset'],
	$issued_attributes['issuer'],
	$issued_attributes['label']
);
$issued_block = serialize_block(
	array(
		'blockName'    => 'feyo/testnet-request',
		'attrs'        => $issued_attributes,
		'innerBlocks'  => array(),
		'innerHTML'    => '',
		'innerContent' => array(),
	)
);
feyo_wp_check( do_shortcode( $issued_shortcode ) === do_blocks( $issued_block ), 'issued-asset block and shortcode render identical request HTML' );

$script_label = '<script>alert(1)</script>';
$script_shortcode = sprintf(
	'[feyo_request recipient="%s" amount="3" asset="XLM" label="%s"]',
	$recipient,
	$script_label
);
$script_block = serialize_block(
	array(
		'blockName'    => 'feyo/testnet-request',
		'attrs'        => array_merge( $attributes, array( 'label' => $script_label ) ),
		'innerBlocks'  => array(),
		'innerHTML'    => '',
		'innerContent' => array(),
	)
);
foreach ( array( do_shortcode( $script_shortcode ), do_blocks( $script_block ) ) as $html ) {
	feyo_wp_check( false === strpos( $html, '<script' ), 'script label is not emitted as executable HTML' );
	feyo_wp_check( false !== strpos( $html, '&lt;script&gt;alert(1)&lt;/script&gt;' ), 'script label is shown as escaped text' );
}

$invalid_block = feyo_render_request_block(
	array(
		'recipient' => 'not-a-public-address',
		'amount'    => '1e3',
		'asset'     => 'XLM',
		'issuer'    => '',
		'label'     => 'Invalid',
	)
);
feyo_wp_check( false === strpos( $invalid_block, '<a ' ), 'invalid recipient or amount does not produce a link' );
feyo_wp_check( false !== strpos( $invalid_block, 'Stellar Testnet, no real value.' ), 'invalid block keeps the Testnet warning visible' );
$invalid_shortcode_address = do_shortcode( '[feyo_request recipient="not-a-public-address" amount="3" asset="XLM"]' );
feyo_wp_check( false === strpos( $invalid_shortcode_address, '<a ' ), 'invalid shortcode recipient does not produce a link' );

$admin_id = wp_insert_user(
	array(
		'user_login' => 'feyo-plugin-test-admin',
		'user_pass'  => wp_generate_password(),
		'role'       => 'administrator',
	)
);
feyo_wp_check( ! is_wp_error( $admin_id ), 'test administrator can be created' );
if ( ! is_wp_error( $admin_id ) ) {
	wp_set_current_user( $admin_id );
	$valid_settings = feyo_sanitize_settings( array( 'address' => $recipient ) );
	feyo_wp_check( isset( $valid_settings['address'] ) && $recipient === $valid_settings['address'], 'administrator can save a valid recipient' );
	update_option( 'feyo_settings', $valid_settings );
	$invalid_settings = feyo_sanitize_settings( array( 'address' => 'not-a-public-address' ) );
	feyo_wp_check( isset( $invalid_settings['address'] ) && $recipient === $invalid_settings['address'], 'invalid recipient is rejected without replacing the saved setting' );
	$tagged_settings = feyo_sanitize_settings( array( 'address' => '<b>' . $recipient . '</b>' ) );
	feyo_wp_check( isset( $tagged_settings['address'] ) && $recipient === $tagged_settings['address'], 'tagged recipient is rejected rather than normalized into a valid address' );
	$malformed_settings = feyo_sanitize_settings( array( 'address' => array( $recipient ) ) );
	feyo_wp_check( isset( $malformed_settings['address'] ) && $recipient === $malformed_settings['address'], 'non-text recipient input is rejected safely' );

	$editor_output = '';
	ob_start();
	feyo_settings_page();
	$editor_output = ob_get_clean();
	feyo_wp_check( false !== strpos( $editor_output, 'Feyo Testnet request' ), 'administrator settings page renders' );
}

$subscriber_id = wp_insert_user(
	array(
		'user_login' => 'feyo-plugin-test-subscriber',
		'user_pass'  => wp_generate_password(),
		'role'       => 'subscriber',
	)
);
feyo_wp_check( ! is_wp_error( $subscriber_id ), 'test subscriber can be created' );
if ( ! is_wp_error( $subscriber_id ) ) {
	wp_set_current_user( $subscriber_id );
	$unauthorized_settings = feyo_sanitize_settings( array( 'address' => 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ' ) );
	feyo_wp_check( isset( $unauthorized_settings['address'] ) && $recipient === $unauthorized_settings['address'], 'non-administrator cannot replace the saved recipient' );
}

$invalid_amount_block = feyo_render_request_block(
	array(
		'recipient' => $recipient,
		'amount'    => '1e3',
		'asset'     => 'XLM',
		'issuer'    => '',
		'label'     => 'Invalid amount',
	)
);
feyo_wp_check( false === strpos( $invalid_amount_block, '<a ' ), 'invalid amount does not produce a link' );
$invalid_shortcode_amount = do_shortcode( sprintf( '[feyo_request recipient="%s" amount="1e3" asset="XLM"]', $recipient ) );
feyo_wp_check( false === strpos( $invalid_shortcode_amount, '<a ' ), 'invalid shortcode amount does not produce a link' );

if ( $failures > 0 ) {
	WP_CLI::error( $failures . ' WordPress integration check(s) failed.' );
}

WP_CLI::success( 'WordPress plugin integration checks passed.' );
