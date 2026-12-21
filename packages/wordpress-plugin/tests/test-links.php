<?php
// Plain PHP tests; run with: php packages/wordpress-plugin/tests/test-links.php
require __DIR__ . '/../feyo-testnet-request/includes/functions.php';

$failures = 0;
function check( $condition, $name ) {
	global $failures;
	if ( ! $condition ) {
		$failures++;
		fwrite( STDERR, "FAIL: $name\n" );
	}
}

$base     = 'https://feyo.example';
$examples = json_decode( file_get_contents( __DIR__ . '/examples.json' ), true );
foreach ( $examples as $example ) {
	$link = feyo_request_link( $base, $example['to'], $example['amount'], $example['asset'] );
	check( $base . '/app/requests' . $example['fragment'] === $link, 'link matches Feyo for ' . $example['name'] );
}

$good = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
check( feyo_valid_public_key( $good ), 'valid address accepted' );
// Same length and alphabet, wrong checksum.
check( ! feyo_valid_public_key( substr( $good, 0, 55 ) . 'B' ), 'bad checksum refused' );
check( ! feyo_valid_public_key( 'S' . substr( $good, 1 ) ), 'secret key prefix refused' );
check( null === feyo_request_link( $base, $good, '0' ), 'zero amount refused' );
check( null === feyo_request_link( $base, $good, '1.00000001' ), 'too many decimals refused' );
check( null === feyo_request_link( $base, $good, '9223372036854.7758' ), 'amount above int64 refused' );
check( null === feyo_request_link( $base, $good, '1e3' ), 'exponent refused' );
check( '12.5' === feyo_normalize_amount( '12.50' ), 'trailing zeros removed' );
check( '12' === feyo_normalize_amount( '12.0' ), 'whole amount stays text' );
check( null === feyo_request_link( $base, $good, '1', array( 'code' => 'XLM', 'issuer' => $good ) ), 'issued XLM refused' );

$html = feyo_render_request(
	array( 'address' => $good, 'asset' => 'XLM', 'base_url' => $base ),
	array( 'amount' => '3', 'label' => '<script>alert(1)</script>' )
);
check( false === strpos( $html, '<script' ), 'script text in a label is not live HTML' );
check( false !== strpos( $html, '&lt;script&gt;alert(1)&lt;/script&gt;' ), 'script text in a label is shown as plain text' );
check( false !== strpos( $html, 'Stellar Testnet, no real value.' ), 'Testnet notice shown' );

exit( $failures ? 1 : 0 );
